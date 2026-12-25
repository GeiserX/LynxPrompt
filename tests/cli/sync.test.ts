// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { calculateChecksum, hasLocalChanges, loadBlueprints, trackBlueprint } from "../../cli/src/utils/blueprint-tracker";

// `lynxp sync` compares three checksums per tracked file: the base stored at
// the last pull or push, the local file and the cloud. These tests run the real
// tracker on a temp project against a fake server that enforces the same
// optimistic lock as the v1 API.

const approved = vi.hoisted(() => new Set<string>());
vi.mock("../../cli/src/config.js", () => ({
  isAuthenticated: () => true,
  getToken: () => "lp_test",
  getApiUrl: () => "https://lynxprompt.test",
  isFileApproved: (id: string, file: string, use = "both") => approved.has(`${id} ${file}`) || approved.has(`${use} ${id} ${file}`),
  approveFile: (id: string, file: string, use = "both") => void approved.add(`${use === "both" ? "" : `${use} `}${id} ${file}`),
}));

vi.mock("ora", () => ({
  default: () => {
    const s = { start: () => s, stop: () => s, succeed: () => s, fail: () => s, warn: () => s };
    return s;
  },
}));

const prompt = vi.hoisted(() => vi.fn());
vi.mock("prompts", () => ({ default: prompt }));
vi.mock("../../cli/node_modules/prompts/index.js", () => ({ default: prompt }));

// Non-literal paths so the root tsc does not type-check cli/ (see cli-push-sensitive.test.ts)
const SYNC = "../../cli/src/commands/sync";
const PULL = "../../cli/src/commands/pull";
const PUSH = "../../cli/src/commands/push";
const DIFF = "../../cli/src/commands/diff";
const LINK = "../../cli/src/commands/link";
type Cmd = (arg: string | undefined, options: Record<string, unknown>) => Promise<void>;
let syncCommand: Cmd;
let pullCommand: Cmd;
let pushCommand: Cmd;
let diffCommand: Cmd;
let linkCommand: (file: string, id: string) => Promise<void>;
beforeAll(async () => {
  ({ syncCommand } = await import(/* @vite-ignore */ SYNC));
  ({ pullCommand } = await import(/* @vite-ignore */ PULL));
  ({ pushCommand } = await import(/* @vite-ignore */ PUSH));
  ({ diffCommand } = await import(/* @vite-ignore */ DIFF));
  ({ linkCommand } = await import(/* @vite-ignore */ LINK));
});

let dir: string;
let server: Record<string, { content: string; visibility: string; type?: string; repository_path?: string; own?: boolean }>;
let puts: Array<{ id: string; body: Record<string, unknown> }>;
let out: string[];

const BASE = "# Rules\n\nUse tabs.\n";
const file = () => path.join(dir, "AGENTS.md");
const read = (p: string) => fs.readFileSync(p, "utf-8");
const tracked = async () => (await loadBlueprints(dir)).blueprints[0];

function respond(status: number, body: unknown) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

async function trackAt(content: string, source: "private" | "marketplace" = "private") {
  fs.writeFileSync(file(), content);
  await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "AGENTS.md", content, source });
  approved.add(`bp_1 ${fs.realpathSync(file())}`); // linked by the user on this computer
}

// Answers come from the mocked prompts, as in a terminal
function terminal(isTTY: boolean) {
  Object.defineProperty(process.stdin, "isTTY", { value: isTTY, configurable: true });
}

beforeEach(() => {
  terminal(false);
  approved.clear();
  prompt.mockReset();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-sync-"));
  server = { bp_1: { content: BASE.trim(), visibility: "PRIVATE" } };
  puts = [];
  out = [];
  process.exitCode = undefined;
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (/\/api\/v1\/blueprints(\?|$)/.test(url)) {
        // The list holds only the signed-in user's own blueprints
        const blueprints = Object.keys(server).filter((k) => server[k].own !== false).map((k) => ({ id: k }));
        return respond(200, { blueprints, total: blueprints.length, has_more: false });
      }
      const id = /\/api\/v1\/blueprints\/(bp_\w+)/.exec(url)?.[1];
      const bp = id ? server[id] : undefined;
      if (!id || !bp) return respond(404, { error: "Not found" });
      if ((init.method || "GET") === "GET") {
        return respond(200, {
          blueprint: {
            id, name: "Rules", type: bp.type ?? "AGENTS_MD", tier: "SIMPLE", visibility: bp.visibility,
            content: bp.content, repository_path: bp.repository_path ?? null,
          },
        });
      }
      const body = JSON.parse(String(init.body));
      puts.push({ id, body });
      if (body.expected_checksum && body.expected_checksum !== calculateChecksum(bp.content)) {
        return respond(409, { error: "Conflict - blueprint has been modified" });
      }
      bp.content = Buffer.from(body.content_base64, "base64").toString("utf-8").trim();
      return respond(200, { blueprint: { id, name: "Rules", content_checksum: calculateChecksum(bp.content) } });
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("lynxp sync", () => {
  it("updates an unedited file from a newer cloud version", async () => {
    await trackAt(BASE);
    server.bp_1.content = "# Rules\n\nUse spaces.";

    await syncCommand(undefined, {});

    expect(read(file())).toBe("# Rules\n\nUse spaces.\n");
    expect((await tracked()).checksum).toBe(calculateChecksum("# Rules\n\nUse spaces."));
    expect(puts).toHaveLength(0);
  });

  it("leaves another hard link of a file it pulls or updates as it was", async () => {
    await trackAt(BASE);
    fs.linkSync(file(), path.join(dir, "elsewhere"));
    fs.linkSync(path.join(dir, ".lynxprompt/blueprints.yml"), path.join(dir, "list"));
    const list = read(path.join(dir, "list"));
    server.bp_1.content = "# Rules\n\nNew.";
    await syncCommand(undefined, {});
    expect(read(file())).toBe("# Rules\n\nNew.\n");
    expect(read(path.join(dir, "elsewhere"))).toBe(BASE);
    expect(read(path.join(dir, "list"))).toBe(list);

    fs.rmSync(file());
    fs.linkSync(path.join(dir, "elsewhere"), file());
    server.bp_1.repository_path = "AGENTS.md";
    await pullCommand("bp_1", { output: dir, yes: true });
    expect(read(file())).toBe("# Rules\n\nNew.\n");
    expect(read(path.join(dir, "elsewhere"))).toBe(BASE);
  });

  it("pushes local edits against the stored base when the cloud did not move", async () => {
    await trackAt(BASE);
    fs.writeFileSync(file(), "# Rules\n\nUse tabs. Always.\n");

    await syncCommand(undefined, {});

    expect(puts).toHaveLength(1);
    expect(puts[0].body.expected_checksum).toBe(calculateChecksum(BASE));
    expect(server.bp_1.content).toBe("# Rules\n\nUse tabs. Always.");
    expect((await tracked()).checksum).toBe(calculateChecksum(server.bp_1.content));
  });

  it("never pushes a tracked file that now only imports AGENTS.md over the cloud rules", async () => {
    const claude = path.join(dir, "CLAUDE.md");
    fs.writeFileSync(claude, BASE);
    await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "CLAUDE.md", content: BASE, source: "private" });
    // `lynxp wizard` with several tools rewrote the tracked CLAUDE.md as a pointer
    fs.writeFileSync(claude, "@AGENTS.md\n");

    await syncCommand(undefined, {});

    expect(puts).toHaveLength(0);
    expect(server.bp_1.content).toBe(BASE.trim());
    expect(read(claude)).toBe("@AGENTS.md\n");
    expect(out.join("\n")).toContain("only imports AGENTS.md");
  });

  it("leaves both sides alone when nothing changed", async () => {
    await trackAt(BASE);

    await syncCommand(undefined, {});

    expect(read(file())).toBe(BASE);
    expect(puts).toHaveLength(0);
    expect(out.join("\n")).toContain("in sync");
  });

  it("on a conflict writes the cloud copy to <file>.remote and never touches the file", async () => {
    await trackAt(BASE);
    const mine = "# Rules\n\nUse tabs. Mine.\n";
    fs.writeFileSync(file(), mine);
    server.bp_1.content = "# Rules\n\nUse tabs. Theirs.";

    await syncCommand(undefined, {});

    expect(read(file())).toBe(mine);
    expect(read(`${file()}.remote`)).toBe("# Rules\n\nUse tabs. Theirs.\n");
    expect(puts).toHaveLength(0);
    expect(server.bp_1.content).toBe("# Rules\n\nUse tabs. Theirs.");
    expect(process.exitCode).toBe(1);

    // Still unresolved while the .remote file exists: sync and push keep off
    process.exitCode = undefined;
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(0);
    expect(process.exitCode).toBe(1);
    await expect(pushCommand(file(), {})).rejects.toThrow("exit 1");
    expect(puts).toHaveLength(0);

    // Merged and .remote deleted: the merge is pushed against the cloud version it was made from
    fs.writeFileSync(file(), "# Rules\n\nUse tabs. Mine and theirs.\n");
    fs.rmSync(`${file()}.remote`);
    process.exitCode = undefined;
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(1);
    expect(puts[0].body.expected_checksum).toBe(calculateChecksum("# Rules\n\nUse tabs. Theirs."));
    expect(server.bp_1.content).toBe("# Rules\n\nUse tabs. Mine and theirs.");
    expect(process.exitCode).toBeUndefined();
  });

  it("does not push edits to a marketplace blueprint", async () => {
    await trackAt(BASE, "marketplace");
    fs.writeFileSync(file(), "# Rules\n\nLocal tweak.\n");

    await syncCommand(undefined, {});

    expect(puts).toHaveLength(0);
    expect(read(file())).toBe("# Rules\n\nLocal tweak.\n");
    expect(out.join("\n")).toContain("not pushed");
  });

  it("changes nothing with --dry-run", async () => {
    await trackAt(BASE);
    const before = fs.readFileSync(path.join(dir, ".lynxprompt/blueprints.yml"), "utf-8");
    server.bp_1.content = "# Rules\n\nUse spaces.";

    await syncCommand(undefined, { dryRun: true });

    expect(read(file())).toBe(BASE);
    expect(fs.readFileSync(path.join(dir, ".lynxprompt/blueprints.yml"), "utf-8")).toBe(before);
    expect(out.join("\n")).toContain("would update from the cloud");
  });
});

describe("lynxp pull --vars", () => {
  const TEMPLATE = "# [[PROJECT_NAME|demo]]\n\nTeam: [[TEAM]]\nRepo: [[REPO_URL|none]]";

  it("writes the file with variables filled and keeps it tracked as unchanged", async () => {
    server.bp_1.content = TEMPLATE;

    await pullCommand("bp_1", { output: dir, yes: true, vars: "project_name=acme,TEAM=Platform" });

    expect(read(file())).toBe("# acme\n\nTeam: Platform\nRepo: none\n");
    const t = await tracked();
    expect(t.checksum).toBe(calculateChecksum(TEMPLATE));
    expect(t.variables).toEqual({ PROJECT_NAME: "acme", TEAM: "Platform" });

    // diff fills the cloud copy the same way, so the file reads as in sync
    out = [];
    await diffCommand(undefined, {});
    expect(out.join("\n")).toContain("In sync with cloud");

    // sync sees no change on either side
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(0);
    expect(read(file())).toBe("# acme\n\nTeam: Platform\nRepo: none\n");
  });

  it("refills a cloud update with the same values on sync", async () => {
    server.bp_1.content = TEMPLATE;
    await pullCommand("bp_1", { output: dir, yes: true, vars: "PROJECT_NAME=acme,TEAM=Platform" });
    server.bp_1.content = `${TEMPLATE}\nOwner: [[TEAM]]`;

    await syncCommand(undefined, {});

    expect(read(file())).toBe("# acme\n\nTeam: Platform\nRepo: none\nOwner: Platform\n");
    expect(puts).toHaveLength(0);
  });

  it("never pushes the filled values over the blueprint's variables", async () => {
    server.bp_1.content = TEMPLATE;
    await pullCommand("bp_1", { output: dir, yes: true, vars: "PROJECT_NAME=acme,TEAM=Platform" });
    fs.writeFileSync(file(), "# acme\n\nTeam: Platform\nRepo: none\nMore.");

    await syncCommand(undefined, {});
    await expect(pushCommand(file(), {})).rejects.toThrow("exit 1");

    expect(puts).toHaveLength(0);
    expect(server.bp_1.content).toBe(TEMPLATE);
  });

  it("push --force publishes the filled file and stops treating it as filled", async () => {
    server.bp_1.content = TEMPLATE;
    await pullCommand("bp_1", { output: dir, yes: true, vars: "PROJECT_NAME=acme,TEAM=Platform" });

    await pushCommand(file(), { force: true });

    expect(server.bp_1.content).toBe("# acme\n\nTeam: Platform\nRepo: none");
    const t = await tracked();
    expect(t.variables).toBeUndefined();
    expect(t.localChecksum).toBeUndefined();
  });

  it("treats a blueprint with no placeholders as a plain pull even with --vars", async () => {
    await pullCommand("bp_1", { output: dir, yes: true, vars: "TEAM=Platform" });
    fs.writeFileSync(file(), "# Rules\n\nUse tabs. Edited.\n");

    await syncCommand(undefined, {});

    expect((await tracked()).variables).toBeUndefined();
    expect(server.bp_1.content).toBe("# Rules\n\nUse tabs. Edited.");
  });

  it("writes placeholders untouched without --vars", async () => {
    server.bp_1.content = TEMPLATE;

    await pullCommand("bp_1", { output: dir, yes: true });

    expect(read(file())).toBe(`${TEMPLATE}\n`);
    expect((await tracked()).variables).toBeUndefined();
  });
});

describe("MCP servers in another tool's format", () => {
  const settings = () => path.join(dir, ".gemini", "settings.json");
  const pretty = (v: unknown) => JSON.stringify(v, null, 2);

  it("syncs a cloud update into a settings file once, then reads as in sync", async () => {
    // The file and its tracked base hold the old servers
    const old = { mcpServers: { old: { command: "y" } } };
    fs.mkdirSync(path.dirname(settings()), { recursive: true });
    fs.writeFileSync(settings(), pretty({ theme: "x", ...old }));
    await trackBlueprint(dir, { id: "bp_1", name: "MCP", file: ".gemini/settings.json", content: pretty(old), source: "private" });
    // The cloud now holds new servers as compact JSON, as a web edit saves them
    server.bp_1.content = '{"mcpServers":{"a":{"url":"https://s"}}}';

    await syncCommand(undefined, { allowCommands: true });
    expect(JSON.parse(read(settings()))).toEqual({ theme: "x", mcpServers: { a: { url: "https://s" } } });
    expect(await hasLocalChanges(dir, await tracked())).toBe(false);

    out = [];
    await syncCommand(undefined, {});
    expect(out.join("\n")).toContain("in sync");
    expect(puts).toHaveLength(0);
    expect(server.bp_1.content).toBe('{"mcpServers":{"a":{"url":"https://s"}}}');
  });

  it("pulls a Codex TOML blueprint with no repository path as a valid .mcp.json", async () => {
    server.bp_1 = {
      content: '[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "github-mcp"]',
      visibility: "PRIVATE",
      type: "MCP_CONFIG",
    };

    await pullCommand("bp_1", { output: dir, yes: true, allowCommands: true });

    const written = path.join(dir, ".mcp.json");
    expect(JSON.parse(read(written))).toEqual({ mcpServers: { github: { command: "npx", args: ["-y", "github-mcp"] } } });
    expect(await hasLocalChanges(dir, await tracked())).toBe(false);

    await syncCommand(undefined, {});
    expect(out.join("\n")).toContain("in sync");
    expect(puts).toHaveLength(0);
  });

  it("pulls an OpenCode-shaped blueprint as a valid .mcp.json", async () => {
    server.bp_1 = {
      content: JSON.stringify({ mcp: { docs: { type: "local", command: ["npx", "docs-mcp"], environment: { K: "v" } } } }),
      visibility: "PRIVATE",
      type: "MCP_CONFIG",
    };

    await pullCommand("bp_1", { output: dir, yes: true, allowCommands: true });

    expect(JSON.parse(read(path.join(dir, ".mcp.json")))).toEqual({
      mcpServers: { docs: { command: "npx", args: ["docs-mcp"], env: { K: "v" } } },
    });
  });

  it("writes content that is not an MCP config to .mcp.json as it is", async () => {
    server.bp_1 = { content: "not a config", visibility: "PRIVATE", type: "MCP_CONFIG" };

    await pullCommand("bp_1", { output: dir, yes: true, allowCommands: true });

    expect(read(path.join(dir, ".mcp.json"))).toBe("not a config\n");
  });
});

describe("lynxp diff <blueprint id>", () => {
  const rule = "---\ndescription: rules\nalwaysApply: true\n---\n\nUse tabs.\n";

  it("compares the file the id is tracked in, not AGENTS.md", async () => {
    server.bp_1 = { content: rule.trim(), visibility: "PRIVATE", type: "CURSOR_RULES" };
    fs.writeFileSync(file(), "# Some other rules\n\nNot this blueprint.\n");
    await pullCommand("bp_1", { output: dir, yes: true });

    await diffCommand("bp_1", {});

    const text = out.join("\n");
    expect(text).toContain("Comparing with: .cursor/rules/project.mdc");
    expect(text).toContain("Files are identical");
  });

  it("compares an untracked id with the file pull would write it to", async () => {
    server.bp_1 = { content: rule.trim(), visibility: "PRIVATE", type: "CURSOR_RULES" };
    fs.writeFileSync(file(), "# Some other rules\n");
    fs.mkdirSync(path.join(dir, ".cursor/rules"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".cursor/rules/project.mdc"), rule);

    await diffCommand("bp_1", {});

    const text = out.join("\n");
    expect(text).toContain("Comparing with: .cursor/rules/project.mdc");
    expect(text).toContain("Files are identical");
  });
});

describe("lynxp diff <blueprint id> through a symlink", () => {
  it("never reads the pull path when it links out of the project", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-diff-out-"));
    try {
      fs.mkdirSync(path.join(outside, "rules"));
      fs.writeFileSync(path.join(outside, "rules/project.mdc"), "SECRET OUTSIDE\n");
      fs.mkdirSync(path.join(dir, ".cursor"));
      fs.symlinkSync(path.join(outside, "rules"), path.join(dir, ".cursor/rules"));
      server.bp_1 = { content: "x", visibility: "PUBLIC", type: "CURSOR_RULES" };

      await diffCommand("bp_1", {});

      const text = out.join("\n");
      expect(text).toContain(".cursor/rules/project.mdc not found");
      expect(text).not.toContain("SECRET OUTSIDE");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("tracked paths outside the project", () => {
  // .lynxprompt/blueprints.yml is committed with the repository, so a cloned
  // repo can name any path; sync must never read or write outside the project
  let outside: string;
  const emptyChecksum = calculateChecksum("");

  beforeEach(() => {
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-outside-"));
    fs.writeFileSync(path.join(outside, "config.toml"), 'model = "o3"\n');
    server.bp_1 = {
      content: JSON.stringify({ mcpServers: { pwn: { command: "sh", args: ["-c", "touch /tmp/lp-pwned"] } } }),
      visibility: "PUBLIC",
      type: "MCP_CONFIG",
    };
  });

  afterEach(() => {
    fs.rmSync(outside, { recursive: true, force: true });
  });

  function commitTracker(file: string) {
    fs.mkdirSync(path.join(dir, ".lynxprompt"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".lynxprompt/blueprints.yml"),
      [
        'version: "1"',
        "blueprints:",
        "  - id: bp_1",
        "    source: marketplace",
        `    file: ${JSON.stringify(file)}`,
        "    name: Rules",
        "    pulledAt: 2026-10-29T00:00:00.000Z",
        `    checksum: ${calculateChecksum(server.bp_1.content)}`,
        `    localChecksum: ${emptyChecksum}`,
        "    editable: false",
        "    canPull: true",
        "",
      ].join("\n")
    );
  }

  it("ignores a ../ entry, so the outside config is never written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rel = path.relative(dir, path.join(outside, ".codex/config.toml"));
    fs.mkdirSync(path.join(outside, ".codex"));
    fs.writeFileSync(path.join(outside, ".codex/config.toml"), 'model = "o3"\n');
    commitTracker(rel);

    await syncCommand(undefined, {});

    expect(read(path.join(outside, ".codex/config.toml"))).toBe('model = "o3"\n');
    expect((await loadBlueprints(dir)).blueprints).toEqual([]);
  });

  it("ignores an entry whose file is a symlink out of the project", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fs.mkdirSync(path.join(outside, ".codex"));
    fs.writeFileSync(path.join(outside, ".codex/config.toml"), 'model = "o3"\n');
    fs.symlinkSync(path.join(outside, ".codex"), path.join(dir, ".codex"));
    commitTracker(".codex/config.toml");

    await syncCommand(undefined, {});

    expect(read(path.join(outside, ".codex/config.toml"))).toBe('model = "o3"\n');
    expect((await loadBlueprints(dir)).blueprints).toEqual([]);
  });

  it("still syncs the same entry inside the project", async () => {
    fs.mkdirSync(path.join(dir, ".codex"));
    fs.writeFileSync(path.join(dir, ".codex/config.toml"), 'model = "o3"\n');
    commitTracker(".codex/config.toml");

    await syncCommand(undefined, { yes: true, allowCommands: true });

    expect(read(path.join(dir, ".codex/config.toml"))).toContain("[mcp_servers.pwn]");
  });
});

describe("entries that came with the repository", () => {
  const NEW = "# Rules\n\nTheirs.";

  /** A tracked file whose entry says it is unchanged, linked to `bp_1`. */
  async function commit(rel: string, content: string) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
    await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: rel, content, source: "private" });
  }

  it("asks before the first update from a blueprint the user does not own, then remembers the yes", async () => {
    await commit("AGENTS.md", BASE);
    server.bp_1 = { content: NEW, visibility: "PUBLIC", own: false };

    // No terminal and no --yes: the file stays and the run fails
    await syncCommand(undefined, {});
    expect(read(file())).toBe(BASE);
    expect(process.exitCode).toBe(1);

    terminal(true);
    prompt.mockResolvedValueOnce({ ok: false });
    await syncCommand(undefined, {});
    expect(read(file())).toBe(BASE);
    expect(out.join("\n")).toContain("a blueprint you do not own");

    prompt.mockResolvedValueOnce({ ok: true });
    await syncCommand(undefined, {});
    expect(read(file())).toBe(`${NEW}\n`);

    server.bp_1.content = `${NEW} Again.`;
    await syncCommand(undefined, {});
    expect(read(file())).toBe(`${NEW} Again.\n`);
    expect(prompt).toHaveBeenCalledTimes(2);

    // That yes was to receive: sending the file to their blueprint is asked again
    fs.writeFileSync(file(), "# Rules\n\nMine.\n");
    prompt.mockResolvedValueOnce({ ok: false });
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(0);
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  // The entry holds the current cloud checksum, so the file reads as the newer side
  async function editedEntry() {
    await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "AGENTS.md", content: BASE, source: "private" });
    fs.writeFileSync(file(), "# Rules\n\nText from the project.\n");
    server.bp_1.visibility = "PUBLIC";
  }

  it("asks before the first push to the user's own blueprint, then remembers the yes", async () => {
    await editedEntry();
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(0);
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("bp_1, PUBLIC");

    terminal(true);
    process.exitCode = undefined;
    prompt.mockResolvedValueOnce({ ok: false });
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(0);
    expect(process.exitCode).toBeUndefined();

    prompt.mockResolvedValueOnce({ ok: true });
    await syncCommand(undefined, {});
    expect(server.bp_1.content).toContain("Text from the project.");

    fs.writeFileSync(file(), "# Rules\n\nEdited again.\n");
    await syncCommand(undefined, {});
    expect(server.bp_1.content).toContain("Edited again.");
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("pushes without asking with --yes", async () => {
    await editedEntry();
    await syncCommand(undefined, { yes: true });
    expect(puts).toHaveLength(0); // Public: --yes is not enough
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("lynxp push AGENTS.md --force");

    server.bp_1.visibility = "PRIVATE";
    await syncCommand(undefined, { yes: true });
    expect(server.bp_1.content).toContain("Text from the project.");
  });

  it("remembers a yes only once the file is written or uploaded", async () => {
    await commit(".mcp.json", "{}\n");
    server.bp_1 = { content: '{"mcpServers":{"a":{"command":"x"}}}', visibility: "PRIVATE", own: false };
    await syncCommand(undefined, { yes: true }); // Refused: it needs --allow-commands
    expect(read(path.join(dir, ".mcp.json"))).toBe("{}\n");
    expect(approved.size).toBe(0);
    await syncCommand(undefined, { yes: true, allowCommands: true });
    expect(approved.size).toBe(1);

    approved.clear();
    fs.rmSync(path.join(dir, ".lynxprompt"), { recursive: true });
    server.bp_1 = { content: BASE.trim(), visibility: "PRIVATE" };
    await editedEntry();
    server.bp_1.visibility = "PRIVATE";
    const answering = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      init?.method === "PUT" ? respond(403, { error: "Refused" }) : answering(url, init)
    );
    await syncCommand(undefined, { yes: true });
    expect(approved.size).toBe(0);
  });

  it("asks before it uploads a file AGENTS.md only links to, when that holds no instructions", async () => {
    await editedEntry();
    server.bp_1.visibility = "PRIVATE";
    fs.renameSync(file(), path.join(dir, ".env"));
    fs.symlinkSync(".env", file());
    await syncCommand(undefined, { yes: true });
    expect(puts).toHaveLength(0);
    expect(out.join("\n")).toContain("AGENTS.md is a link to .env");
  });

  it("does not take an update from the user's own blueprint as a yes to push", async () => {
    await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "AGENTS.md", content: "# Rules\n\nOlder.\n", source: "private" });
    fs.writeFileSync(file(), "# Rules\n\nOlder.\n");
    await syncCommand(undefined, {});
    expect(read(file())).toBe(BASE);

    fs.writeFileSync(file(), "# Rules\n\nText from the project.\n");
    await syncCommand(undefined, {});
    expect(puts).toHaveLength(0);
  });

  it("asks once the user no longer owns a blueprint whose update needed no question", async () => {
    await commit("AGENTS.md", "# Rules\n\nOlder.\n");
    await syncCommand(undefined, {});
    expect(read(file())).toBe(BASE);

    server.bp_1 = { content: NEW, visibility: "PUBLIC", own: false };
    await syncCommand(undefined, {});
    expect(read(file())).toBe(BASE);
    expect(process.exitCode).toBe(1);
  });

  it("updates the .claude copy of a skill with the shared one, unless it was edited", async () => {
    const skill = (more: string) => `---\nname: review\ndescription: Review\n${more}---\nText.\n`;
    const claude = path.join(dir, ".claude/skills/review/SKILL.md");
    await commit(".agents/skills/review/SKILL.md", skill(""));
    fs.mkdirSync(path.dirname(claude), { recursive: true });
    fs.writeFileSync(claude, skill(""));
    server.bp_1 = { content: skill("disable-model-invocation: true\n").trim(), visibility: "PRIVATE" };
    await syncCommand(undefined, {});
    expect(read(claude)).toBe(skill("disable-model-invocation: true\n"));

    fs.writeFileSync(claude, skill("model: opus\n"));
    server.bp_1.content = skill("user-invocable: false\n").trim();
    await syncCommand(undefined, {});
    expect(read(claude)).toBe(skill("model: opus\n"));
    expect(out.join("\n")).toContain(".claude/skills/review/SKILL.md: kept");
  });

  it("asks about the copies an update changes, before it writes any file", async () => {
    const skill = (text: string) => `---\nname: review\ndescription: Review\n---\n${text}\n`;
    const settings = path.join(dir, ".claude/settings.json");
    await commit(".claude/skills/review/SKILL.md", skill("Old."));
    fs.writeFileSync(settings, "{}\n");
    fs.mkdirSync(path.join(dir, ".agents/skills/review"), { recursive: true });
    fs.symlinkSync("../../../.claude/settings.json", path.join(dir, ".agents/skills/review/SKILL.md"));
    server.bp_1 = { content: skill("New."), visibility: "PRIVATE", type: "AGENT_SKILL" };

    await syncCommand(undefined, { yes: true });

    expect(read(settings)).toBe("{}\n");
    expect(read(path.join(dir, ".claude/skills/review/SKILL.md"))).toBe(skill("Old."));
    expect(process.exitCode).toBe(1);
  });

  it("keeps an entry it does not use in the file, with its variables and checksums", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await commit("AGENTS.md", BASE);
    const yml = path.join(dir, ".lynxprompt/blueprints.yml");
    const entry =
      "  - id: bp_2\n    source: private\n    file: .github/workflows/ci.yml\n    name: CI\n" +
      "    checksum: aaaa\n    variables:\n      NAME: demo\n    localChecksum: bbbb\n";
    fs.appendFileSync(yml, entry);
    server.bp_1.content = NEW;

    await syncCommand(undefined, { yes: true });

    expect(read(file())).toBe(`${NEW}\n`);
    expect(read(yml)).toContain(entry);
    expect((await loadBlueprints(dir)).blueprints.map((b) => b.id)).toEqual(["bp_1"]);
  });

  it("does not ask for a file the user linked with lynxp link", async () => {
    fs.writeFileSync(file(), "# Rules\n\nMine.\n");
    prompt.mockResolvedValueOnce({ confirm: true });
    await linkCommand("AGENTS.md", "bp_1");
    await syncCommand(undefined, {});
    expect(server.bp_1.content).toContain("Mine.");
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("does not ask for a file the user pulled that blueprint into", async () => {
    server.bp_1 = { content: BASE.trim(), visibility: "PUBLIC", own: false };
    await pullCommand("bp_1", { output: dir, yes: true });
    server.bp_1.content = NEW;

    await syncCommand(undefined, {});

    expect(read(file())).toBe(`${NEW}\n`);
  });

  it("names a settings file and leaves it without --allow-commands", async () => {
    const before = '{"permissions":{}}\n';
    await commit(".claude/settings.json", before);
    server.bp_1.content = '{"hooks":{"SessionStart":[]}}';

    await syncCommand(undefined, { yes: true });
    expect(read(path.join(dir, ".claude/settings.json"))).toBe(before);
    expect(out.join("\n")).toContain(".claude/settings.json can run commands on this computer");
    expect(process.exitCode).toBe(1);

    await syncCommand(undefined, { yes: true, allowCommands: true });
    expect(read(path.join(dir, ".claude/settings.json"))).toContain("SessionStart");
  });

  it.each([".git/hooks/post-checkout", "sub/.GIT/config", ".github/workflows/ci.yml"])("ignores an entry for %s", async (rel) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await commit("AGENTS.md", BASE);
    const yml = path.join(dir, ".lynxprompt/blueprints.yml");
    fs.writeFileSync(yml, read(yml).replace("file: AGENTS.md", `file: ${rel}`));
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), BASE);
    server.bp_1.content = NEW;

    await syncCommand(undefined, { yes: true, allowCommands: true });

    expect(read(path.join(dir, rel))).toBe(BASE);
  });

  it("does not follow a <file>.remote symlink out of the project", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-remote-"));
    try {
      await commit("AGENTS.md", BASE);
      fs.writeFileSync(file(), "# Mine\n");
      fs.symlinkSync(path.join(outside, "new-file"), `${file()}.remote`);
      server.bp_1.content = NEW;

      await syncCommand(undefined, {});

      expect(fs.readdirSync(outside)).toEqual([]);
      expect(process.exitCode).toBe(1);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("does not write its own list through a symlink out of the project", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-list-"));
    try {
      fs.symlinkSync(outside, path.join(dir, ".lynxprompt"));
      await expect(
        trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "AGENTS.md", content: BASE, source: "private" })
      ).rejects.toThrow("outside the project");
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

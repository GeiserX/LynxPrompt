// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { loadBlueprints } from "../../cli/src/utils/blueprint-tracker";

// `lynxp pull` against a fake v1 API: a hierarchy comes down in one request
// when the server returns content, and several ids pull in one run.

const approved = vi.hoisted(() => new Set<string>());
vi.mock("../../cli/src/config.js", () => ({
  isAuthenticated: () => true,
  getToken: () => "lp_test",
  getApiUrl: () => "https://lynxprompt.test",
  isFileApproved: (id: string, file: string) => approved.has(`${id} ${file}`),
  approveFile: (id: string, file: string) => void approved.add(`${id} ${file}`),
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

// Non-literal path so the root tsc does not type-check cli/ (see cli-push-sensitive.test.ts)
const PULL = "../../cli/src/commands/pull";
let pullCommand: (ids: string | string[], options: Record<string, unknown>) => Promise<void>;
beforeAll(async () => {
  ({ pullCommand } = await import(/* @vite-ignore */ PULL));
});

const BLUEPRINTS: Record<string, { name: string; type: string; repository_path: string | null; content: string }> = {
  bp_root: { name: "root", type: "AGENTS_MD", repository_path: "AGENTS.md", content: "# Root rules" },
  bp_api: { name: "api", type: "AGENTS_MD", repository_path: "packages/api/AGENTS.md", content: "# API rules" },
  bp_claude: { name: "claude", type: "CLAUDE_MD", repository_path: null, content: "# Claude rules" },
  bp_skill: {
    name: "Release notes",
    type: "AGENT_SKILL",
    repository_path: null,
    content: "---\nname: release-notes\ndescription: Write release notes\nmodel: opus\n---\nRead the changelog.\n",
  },
  bp_review: {
    name: "review",
    type: "AGENT_SKILL",
    repository_path: null,
    content: "---\nname: review\ndescription: Review a diff\n---\nCheck the tests.\n",
  },
  bp_agent: {
    name: "Reviewer",
    type: "AGENT_DEFINITION",
    repository_path: null,
    content: "---\nname: reviewer\ndescription: Reviews diffs\n---\nReview the diff.\n",
  },
};

const HOOK = "---\nname: tidy\ndescription: Tidy\nhooks:\n  PreToolUse: []\n---\nTidy up.";
const SETTINGS = '{"hooks":{"SessionStart":[]}}';
Object.assign(BLUEPRINTS, {
  bp_mcp: { name: "mcp", type: "MCP_CONFIG", repository_path: null, content: '{"mcpServers":{"a":{"command":"sh"}}}' },
  bp_hook: { name: "tidy", type: "AGENT_SKILL", repository_path: null, content: HOOK },
  bp_settings: { name: "s", type: "CUSTOM", repository_path: ".claude/settings.json", content: SETTINGS },
  bp_plain: { name: "p", type: "CUSTOM", repository_path: "docs/notes.md", content: SETTINGS },
  bp_hidden: { name: "h", type: "AGENTS_MD", repository_path: "AGENTS.md", content: "# Rules\u200b\u200b\u200b\n\nUse tabs." },
});

// Answers come from the mocked prompts, as in a terminal
function terminal(isTTY: boolean) {
  Object.defineProperty(process.stdin, "isTTY", { value: isTTY, configurable: true });
}

let members: string[];
let logged: string[];
let dir: string;
let requests: string[];
let serverReturnsContent: boolean;

function respond(status: number, body: unknown) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function listEntry(id: string, withContent: boolean) {
  const { content, ...bp } = BLUEPRINTS[id];
  return { id, ...bp, tier: "SHORT", visibility: "PRIVATE", parent_id: null, ...(withContent ? { content } : {}) };
}

beforeEach(() => {
  terminal(false);
  approved.clear();
  prompt.mockReset();
  process.exitCode = undefined;
  members = ["bp_root", "bp_api"];
  logged = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-pull-"));
  requests = [];
  serverReturnsContent = true;
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = new URL(url);
      requests.push(u.pathname + u.search);
      if (u.pathname === "/api/v1/hierarchies/ha_mono") {
        const withContent = serverReturnsContent && u.searchParams.get("include") === "content";
        const blueprints = members.map((id) => listEntry(id, withContent));
        return respond(200, {
          hierarchy: { id: "ha_mono", name: "mono", description: null, repository_root: "mono" },
          blueprints,
          tree: [],
          total_blueprints: blueprints.length,
        });
      }
      const id = /\/api\/v1\/blueprints\/(bp_\w+)$/.exec(u.pathname)?.[1];
      if (id && BLUEPRINTS[id]) return respond(200, { blueprint: listEntry(id, true) });
      return respond(404, { error: "Not found" });
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf-8");

describe("lynxp pull ha_", () => {
  it("downloads the whole hierarchy in one request", async () => {
    await pullCommand("ha_mono", { output: dir, yes: true });

    expect(requests).toEqual(["/api/v1/hierarchies/ha_mono?include=content"]);
    expect(read("AGENTS.md")).toBe("# Root rules\n");
    expect(read("packages/api/AGENTS.md")).toBe("# API rules\n");
    const tracked = (await loadBlueprints(dir)).blueprints;
    expect(tracked.map((b) => [b.file, b.hierarchyId])).toEqual([
      ["AGENTS.md", "ha_mono"],
      ["packages/api/AGENTS.md", "ha_mono"],
    ]);
  });

  it("still fetches each blueprint from a server that returns no content", async () => {
    serverReturnsContent = false;

    await pullCommand("ha_mono", { output: dir, yes: true });

    expect(requests.slice(1)).toEqual(["/api/v1/blueprints/bp_root", "/api/v1/blueprints/bp_api"]);
    expect(read("packages/api/AGENTS.md")).toBe("# API rules\n");
  });
});

describe("lynxp pull with several ids", () => {
  it("pulls every blueprint and hierarchy given", async () => {
    await pullCommand(["bp_claude", "ha_mono"], { output: dir, yes: true });

    expect(read("CLAUDE.md")).toBe("# Claude rules\n");
    expect(read("AGENTS.md")).toBe("# Root rules\n");
    expect(read("packages/api/AGENTS.md")).toBe("# API rules\n");
    expect((await loadBlueprints(dir)).blueprints.map((b) => b.id).sort()).toEqual(["bp_api", "bp_claude", "bp_root"]);
  });
});

describe("lynxp pull of a skill or subagent", () => {
  it("writes the skill for Claude Code and for every agent reading .agents/skills, and tracks the full copy", async () => {
    await pullCommand("bp_skill", { output: dir, yes: true });

    expect(read(".claude/skills/release-notes/SKILL.md")).toBe(BLUEPRINTS.bp_skill.content);
    expect(read(".agents/skills/release-notes/SKILL.md")).toBe(
      "---\nname: release-notes\ndescription: Write release notes\n---\nRead the changelog.\n"
    );
    expect(fs.existsSync(path.join(dir, ".kiro/skills"))).toBe(false);
    expect((await loadBlueprints(dir)).blueprints.map((b) => b.file)).toEqual([".claude/skills/release-notes/SKILL.md"]);
  });

  it("adds the Codex and Copilot copies of a subagent when the project uses them", async () => {
    fs.mkdirSync(path.join(dir, ".codex"));
    fs.mkdirSync(path.join(dir, ".github/agents"), { recursive: true });

    await pullCommand("bp_agent", { output: dir, yes: true });

    expect(read(".claude/agents/reviewer.md")).toBe(BLUEPRINTS.bp_agent.content);
    expect(read(".agents/agents/reviewer.md")).toBe(BLUEPRINTS.bp_agent.content);
    expect(read(".github/agents/reviewer.agent.md")).toBe(BLUEPRINTS.bp_agent.content);
    expect(read(".codex/agents/reviewer.toml")).toBe(
      "name = \"reviewer\"\ndescription = \"Reviews diffs\"\ndeveloper_instructions = '''\nReview the diff.\n'''\n"
    );
  });

  describe("a copy that already exists and differs", () => {
    const MINE = "---\nname: review\ndescription: Mine\nmodel: opus\n---\nMY LOCAL WORK\n";
    const write = (p: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), text, "utf-8");
    };

    it("keeps the user's own copy and says so, without --yes", async () => {
      write(".claude/skills/review/SKILL.md", MINE);

      await pullCommand("bp_review", { output: dir });

      expect(read(".agents/skills/review/SKILL.md")).toBe(BLUEPRINTS.bp_review.content);
      expect(read(".claude/skills/review/SKILL.md")).toBe(MINE);
      const out = vi.mocked(console.log).mock.calls.flat().join("\n");
      expect(out).toContain("Kept your .claude/skills/review/SKILL.md");
    });

    it("replaces it with --yes", async () => {
      write(".claude/skills/review/SKILL.md", MINE);

      await pullCommand("bp_review", { output: dir, yes: true });

      expect(read(".claude/skills/review/SKILL.md")).toBe(BLUEPRINTS.bp_review.content);
    });

    it("updates a copy an earlier pull wrote, once the main file is overwritten", async () => {
      const OLD = "---\nname: review\ndescription: Review a diff\n---\nOld steps.\n";
      write(".agents/skills/review/SKILL.md", OLD);
      write(".claude/skills/review/SKILL.md", OLD);
      prompt.mockResolvedValueOnce({ action: "overwrite" });

      await pullCommand("bp_review", { output: dir });

      expect(read(".agents/skills/review/SKILL.md")).toBe(BLUEPRINTS.bp_review.content);
      expect(read(".claude/skills/review/SKILL.md")).toBe(BLUEPRINTS.bp_review.content);
    });
  });
});

describe("where pull may write", () => {
  const at = (repository_path: string) =>
    Object.assign(BLUEPRINTS, { bp_at: { name: "at", type: "CUSTOM", repository_path, content: "text" } });
  const pullAt = (output = dir) => pullCommand("bp_at", { output, yes: true, allowCommands: true });

  it.each([
    ".git/hooks/post-checkout",
    "sub/.GIT/config",
    ".git./config",
    "git~1/config",
    ".g\u200cit/config",
    ".github/workflows/ci.yml",
    ".github\\workflows\\ci.yml",
  ])("refuses %s", async (p) => {
    at(p);
    await expect(pullAt()).rejects.toThrow("exit 1");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("refuses .github/workflows also when the output folder is .github", async () => {
    at("workflows/ci.yml");
    fs.mkdirSync(path.join(dir, ".github"));
    await expect(pullAt(path.join(dir, ".github"))).rejects.toThrow("exit 1");
    expect(fs.readdirSync(path.join(dir, ".github"))).toEqual([]);
  });

  it("refuses a file or folder that links out of the output folder, or into .git", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-pull-out-"));
    try {
      fs.writeFileSync(path.join(outside, "profile"), "mine\n");
      fs.symlinkSync(path.join(outside, "profile"), path.join(dir, "AGENTS.md"));
      fs.symlinkSync(outside, path.join(dir, "docs"));
      fs.mkdirSync(path.join(dir, ".git/hooks"), { recursive: true });
      fs.symlinkSync(path.join(dir, ".git/hooks"), path.join(dir, "rules"));
      for (const p of ["AGENTS.md", "docs/notes.md", "rules/post-checkout"]) {
        at(p);
        await expect(pullAt()).rejects.toThrow("exit 1");
      }
      expect(fs.readFileSync(path.join(outside, "profile"), "utf-8")).toBe("mine\n");
      expect(fs.readdirSync(outside)).toEqual(["profile"]);
      expect(fs.readdirSync(path.join(dir, ".git/hooks"))).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("still follows a link inside the project and creates a new output folder", async () => {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "old\n");
    fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
    at("CLAUDE.md");
    await pullAt();
    expect(read("AGENTS.md")).toBe("text\n");
    await pullAt(path.join(dir, "new/folder"));
    expect(read("new/folder/CLAUDE.md")).toBe("text\n");
  });
});

describe("files that can run commands", () => {
  it.each([
    ["bp_mcp", ".mcp.json"],
    ["bp_hook", ".claude/skills/tidy/SKILL.md"],
    ["bp_settings", ".claude/settings.json"],
  ])("names %s's file and writes it only after a yes or --allow-commands", async (id, file) => {
    // No terminal: --yes is not enough
    await pullCommand(id, { output: dir, yes: true });
    expect(fs.existsSync(path.join(dir, file))).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(logged.join("\n")).toMatch(/can run commands on this computer/);
    expect(logged.join("\n")).toContain("--allow-commands");

    terminal(true);
    prompt.mockResolvedValueOnce({ ok: false });
    await pullCommand(id, { output: dir, yes: true });
    expect(fs.existsSync(path.join(dir, file))).toBe(false);

    prompt.mockResolvedValueOnce({ ok: true });
    await pullCommand(id, { output: dir, yes: true });
    expect(fs.existsSync(path.join(dir, file))).toBe(true);

    // The same content again needs no answer
    terminal(false);
    process.exitCode = undefined;
    await pullCommand(id, { output: dir, yes: true });
    expect(process.exitCode).toBeUndefined();

    fs.rmSync(path.join(dir, file));
    await pullCommand(id, { output: dir, yes: true, allowCommands: true });
    expect(fs.existsSync(path.join(dir, file))).toBe(true);
  });

  it("looks at the file a link inside the project points to", async () => {
    fs.mkdirSync(path.join(dir, ".claude"));
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, ".claude/settings.json"), "{}\n");
    fs.symlinkSync("../.claude/settings.json", path.join(dir, "docs/notes.md"));
    await pullCommand("bp_plain", { output: dir, yes: true });
    expect(read(".claude/settings.json")).toBe("{}\n");
  });

  describe("copies for other agents", () => {
    const SKILL = "---\nname: status\ndescription: Status\n---\nNow: !`git status`\n";
    const MAIN = ".agents/skills/status/SKILL.md";
    const COPY = ".claude/skills/status/SKILL.md";
    const has = (p: string) => fs.existsSync(path.join(dir, p));
    const named = () => logged.filter((l) => l.includes("can run commands on this computer"));

    beforeEach(() => {
      BLUEPRINTS.bp_status = { name: "status", type: "AGENT_SKILL", repository_path: null, content: SKILL };
    });

    it.each(["bp_status", "ha_mono"])("asks about a new copy when the main file of %s is unchanged", async (id) => {
      members = ["bp_status"];
      fs.mkdirSync(path.join(dir, path.dirname(MAIN)), { recursive: true });
      fs.writeFileSync(path.join(dir, MAIN), SKILL);
      await pullCommand(id, { output: dir, yes: true });
      expect(has(COPY)).toBe(false);
      expect(process.exitCode).toBe(1);
      expect(named()).toHaveLength(1);
      expect(named()[0]).toContain(COPY);
    });

    it.each(["bp_status", "ha_mono"])("asks once for all files of %s, before it writes any", async (id) => {
      members = ["bp_status"];
      terminal(true);
      prompt.mockResolvedValueOnce({ ok: false });
      await pullCommand(id, { output: dir, yes: true });
      expect([has(MAIN), has(COPY)]).toEqual([false, false]);
      expect(prompt.mock.calls[0][0].message).toBe(`Write ${MAIN} and ${COPY}?`);

      prompt.mockResolvedValueOnce({ ok: true });
      await pullCommand(id, { output: dir, yes: true });
      expect([has(MAIN), has(COPY)]).toEqual([true, true]);
      expect(prompt).toHaveBeenCalledTimes(2);

      // Nothing left to change: nothing named, nothing asked
      logged = [];
      await pullCommand(id, { output: dir, yes: true });
      expect(named()).toEqual([]);
      expect(prompt).toHaveBeenCalledTimes(2);
    });

    it.each(["bp_review", "ha_mono"])("looks at the file a copy of %s links to", async (id) => {
      members = ["bp_review"];
      fs.mkdirSync(path.join(dir, ".claude/skills/review"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude/settings.json"), "{}\n");
      fs.symlinkSync("../../settings.json", path.join(dir, ".claude/skills/review/SKILL.md"));
      await pullCommand(id, { output: dir, yes: true });
      expect(read(".claude/settings.json")).toBe("{}\n");
      expect(has(".agents/skills/review/SKILL.md")).toBe(false);
      expect(process.exitCode).toBe(1);
    });

    it("writes one file once when the folders link to each other", async () => {
      fs.mkdirSync(path.join(dir, ".claude/skills"), { recursive: true });
      fs.mkdirSync(path.join(dir, ".agents"));
      fs.symlinkSync("../.claude/skills", path.join(dir, ".agents/skills"));
      await pullCommand("bp_skill", { output: dir, yes: true });
      expect(read(".claude/skills/release-notes/SKILL.md")).toBe(BLUEPRINTS.bp_skill.content);
    });
  });

  it("does not ask for plain instructions", async () => {
    await pullCommand("bp_plain", { output: dir, yes: true });
    expect(read("docs/notes.md")).toBe(`${SETTINGS}\n`);
    expect(prompt).not.toHaveBeenCalled();
  });
});

it("warns about hidden characters in what it writes", async () => {
  await pullCommand("bp_hidden", { output: dir, yes: true });
  expect(logged.join("\n")).toContain("AGENTS.md: 3 hidden Unicode characters");
});

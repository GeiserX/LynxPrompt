// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { calculateChecksum, loadBlueprints, trackBlueprint } from "../../cli/src/utils/blueprint-tracker";

// `lynxp push` for blueprints that already exist, with the real tracker and a
// fake server: which details an update sends, when a file is recorded as
// synced, and that a cancelled question sends nothing.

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

// Non-literal paths so the root tsc does not type-check cli/ (see cli-push-sensitive.test.ts)
const PUSH = "../../cli/src/commands/push";
const SYNC = "../../cli/src/commands/sync";
type Cmd = (arg: string | undefined, options: Record<string, unknown>) => Promise<void>;
let pushCommand: Cmd;
let syncCommand: Cmd;
beforeAll(async () => {
  ({ pushCommand } = await import(/* @vite-ignore */ PUSH));
  ({ syncCommand } = await import(/* @vite-ignore */ SYNC));
});

type Row = { name: string; content: string; visibility: string; description: string; tags: string[]; repository_path: string; hierarchy_id: string };
let dir: string;
let out: string[];
let rows: Record<string, Row>;
let writes: Array<{ method: string; url: string; body: Record<string, unknown> }>;
let refuse: number | null;

const LOCAL = "# Rules\n\nWritten on this computer.\n";
const CLOUD = "# Rules\n\nOlder text in the cloud.";
const row = (repository_path: string): Row => ({
  name: `Name of ${repository_path}`, content: CLOUD, visibility: "PUBLIC", description: "kept", tags: ["kept"], repository_path, hierarchy_id: "ha_1",
});
const write = (rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
};
const respond = (status: number, body: unknown) =>
  ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;

beforeEach(() => {
  approved.clear();
  prompt.mockReset();
  rows = {};
  writes = [];
  refuse = null;
  out = [];
  process.exitCode = undefined;
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-push-update-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || "GET";
      const body = init.body ? JSON.parse(String(init.body)) : {};
      const id = /\/blueprints\/(bp_\w+)/.exec(url)?.[1];
      if (method === "GET") {
        if (id) return respond(200, { blueprint: { id, ...rows[id] } });
        if (url.includes("/hierarchies")) return respond(200, { hierarchies: [], total: 0, has_more: false });
        const blueprints = Object.entries(rows).map(([key, r]) => ({ id: key, ...r }));
        return respond(200, { blueprints, total: blueprints.length, has_more: false });
      }
      writes.push({ method, url, body });
      if (url.includes("/hierarchies")) return respond(200, { hierarchy: { id: "ha_1", name: body.name } });
      if (refuse) return respond(refuse, { error: "Refused" });
      const { content_base64, ...details } = body;
      const key = id ?? `bp_new${writes.length}`;
      rows[key] = { ...rows[key], ...details, content: Buffer.from(content_base64, "base64").toString("utf-8").trim() };
      return respond(200, { blueprint: { id: key, ...rows[key] } });
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function trackAgents() {
  write("AGENTS.md", LOCAL);
  rows.bp_1 = row("AGENTS.md");
  await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "AGENTS.md", content: CLOUD, source: "private" });
  approved.add(approval()); // linked by the user on this computer
}
/** How the yes for AGENTS.md is remembered. */
const approval = () => `bp_1 ${fs.realpathSync(path.join(dir, "AGENTS.md"))}`;
const terminal = (isTTY: boolean) => Object.defineProperty(process.stdin, "isTTY", { value: isTTY, configurable: true });
const uploads = () => writes.filter((w) => w.url.includes("/blueprints"));

describe("details of an existing blueprint", () => {
  it("sends the visibility, name, description and tags given as options", async () => {
    await trackAgents();
    await pushCommand(path.join(dir, "AGENTS.md"), { visibility: "private", name: "New name", description: "New text", tags: "a, b," });
    expect(rows.bp_1).toMatchObject({ visibility: "PRIVATE", name: "New name", description: "New text", tags: ["a", "b"] });
    expect(out.join("\n")).toContain("Visibility: PRIVATE");
  });

  it("sends only the content when no detail is given", async () => {
    await trackAgents();
    await pushCommand(path.join(dir, "AGENTS.md"), { yes: true });
    expect(Object.keys(writes[0].body).sort()).toEqual(["content_base64", "expected_checksum"]);
    expect(out.join("\n")).toContain("Visibility: PUBLIC");
  });

  it("applies them to a blueprint found on the server by its path", async () => {
    write("AGENTS.md", LOCAL);
    rows.bp_1 = row("AGENTS.md");
    await pushCommand(path.join(dir, "AGENTS.md"), { force: true, yes: true, visibility: "PRIVATE" });
    expect(rows.bp_1).toMatchObject({ visibility: "PRIVATE", name: "Name of AGENTS.md", content: LOCAL.trim() });
  });

  it("--all applies them to every file, and --name only to the hierarchy", async () => {
    await trackAgents(); // tracked here
    write("web/AGENTS.md", LOCAL); // known to the server only
    rows.bp_2 = row("web/AGENTS.md");
    write("api/AGENTS.md", LOCAL); // new
    await pushCommand(undefined, { all: true, yes: true, force: true, name: "Monorepo", visibility: "PRIVATE", description: "d", tags: "t" });

    expect(writes.find((w) => w.url.includes("/hierarchies"))!.body.name).toBe("Monorepo");
    expect(rows.bp_1.name).toBe("Name of AGENTS.md");
    expect(rows.bp_2.name).toBe("Name of web/AGENTS.md");
    expect(Object.keys(rows)).toHaveLength(3);
    for (const r of Object.values(rows)) expect(r).toMatchObject({ visibility: "PRIVATE", description: "d", tags: ["t"] });
  });

  it("--all leaves existing blueprints as they are when the visibility was only a prompt answer", async () => {
    await trackAgents();
    prompt.mockResolvedValueOnce({ confirm: true }).mockResolvedValueOnce({ name: "Monorepo", visibility: "PRIVATE" });
    await pushCommand(undefined, { all: true });
    expect(rows.bp_1.visibility).toBe("PUBLIC");
    expect(rows.bp_1.content).toBe(LOCAL.trim());
  });
});

describe("the link to a blueprint found on the server", () => {
  beforeEach(() => {
    write("AGENTS.md", LOCAL);
    rows.bp_1 = { ...row("AGENTS.md"), visibility: "PRIVATE" };
  });

  for (const status of [422, 403, 500]) {
    it(`is not recorded when the server answers ${status}, and the next sync keeps the file`, async () => {
      refuse = status;
      await expect(pushCommand(path.join(dir, "AGENTS.md"), { yes: true })).rejects.toThrow("exit 1");
      refuse = null;
      expect((await loadBlueprints(dir)).blueprints).toEqual([]);

      await syncCommand(undefined, { yes: true });
      expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf-8")).toBe(LOCAL);
    });
  }

  it("is recorded with the content the server took, and sync does not ask about it", async () => {
    await pushCommand(path.join(dir, "AGENTS.md"), { yes: true });
    const [entry] = (await loadBlueprints(dir)).blueprints;
    expect(entry).toMatchObject({ id: "bp_1", file: "AGENTS.md", checksum: calculateChecksum(LOCAL) });

    write("AGENTS.md", `${LOCAL}\nOne more line.\n`);
    await syncCommand(undefined, {});
    expect(prompt).not.toHaveBeenCalled();
    expect(rows.bp_1.content).toContain("One more line.");
  });
});

describe("a link that came with the repository", () => {
  const push = (options: Record<string, unknown>, all: boolean) =>
    pushCommand(all ? undefined : path.join(dir, "AGENTS.md"), { ...options, ...(all ? { all } : {}) }).catch(() => {
      process.exitCode = 1; // process.exit
    });
  beforeEach(async () => {
    await trackAgents();
    approved.clear();
  });

  // In --all a prompt for the whole push and its name comes first
  const answer = (all: boolean, ok: boolean) => {
    if (all) prompt.mockResolvedValueOnce({ confirm: true }).mockResolvedValueOnce({ name: "Monorepo" });
    prompt.mockResolvedValueOnce({ ok });
  };

  describe.each([["push", false], ["push --all", true]])("%s", (_, all) => {
    it("asks before it replaces the blueprint, and remembers the yes", async () => {
      answer(all, false);
      await push({}, all);
      expect(uploads()).toEqual([]);
      expect(out.join("\n")).toContain('your blueprint "Name of AGENTS.md" (bp_1, PUBLIC)');
      expect(approved.size).toBe(0);

      answer(all, true);
      await push({}, all);
      expect(rows.bp_1.content).toBe(LOCAL.trim());
      expect([...approved]).toEqual([approval()]);

      write("AGENTS.md", `${LOCAL}\nMore.\n`);
      terminal(false);
      await push({ yes: true }, all);
      expect(rows.bp_1.content).toContain("More.");
    });

    it("needs --yes without a terminal, and more than that for a public blueprint", async () => {
      terminal(false);
      if (!all) await push({}, all); // --all asks for its name first
      await push({ yes: true }, all);
      expect(uploads()).toEqual([]);
      expect(process.exitCode).toBe(1);
      expect(out.join("\n")).toContain("--yes does not cover a public blueprint");

      await push({ yes: true, force: true }, all);
      expect(uploads()).toHaveLength(1);
    });

    it("takes --yes for a private one, unless the push would publish it", async () => {
      terminal(false);
      rows.bp_1.visibility = "PRIVATE";
      await push({ yes: true, visibility: "PUBLIC" }, all);
      expect(uploads()).toEqual([]);
      await push({ yes: true }, all);
      expect(uploads()).toHaveLength(1);
    });

    it("does not remember a yes for an upload the server refused", async () => {
      rows.bp_1.visibility = "PRIVATE";
      refuse = 403;
      await push({ yes: true }, all);
      expect(uploads()).toHaveLength(1);
      expect(approved.size).toBe(0);
    });
  });
});

describe("a blueprint found on the server by the file's path", () => {
  const push = (options: Record<string, unknown>, all: boolean) =>
    pushCommand(all ? undefined : path.join(dir, "AGENTS.md"), { yes: true, ...options, ...(all ? { all } : {}) }).catch(() => {
      process.exitCode = 1; // process.exit
    });
  beforeEach(() => {
    write("AGENTS.md", LOCAL);
    rows.bp_1 = { ...row("AGENTS.md"), visibility: "PRIVATE" };
    terminal(false);
  });

  it.each([["push", false], ["push --all", true]])("%s does not publish or replace a public one with --yes alone", async (_, all) => {
    await push({ visibility: "PUBLIC" }, all);
    expect([uploads().length, process.exitCode, approved.size]).toEqual([0, 1, 0]);
    expect(rows.bp_1.visibility).toBe("PRIVATE");

    rows.bp_1.visibility = "PUBLIC";
    await push({}, all);
    expect(uploads()).toEqual([]);

    await push({ force: true }, all);
    expect(rows.bp_1.content).toBe(LOCAL.trim());
  });

  it.each([["push", false], ["push --all", true]])("%s replaces a private one with --yes", async (_, all) => {
    await push({}, all);
    expect(rows.bp_1.content).toBe(LOCAL.trim());
  });
});

it.each([["push", false], ["push --all", true]])("%s that makes a public blueprint private lets sync push it", async (_, all) => {
  await trackAgents();
  await trackBlueprint(dir, { id: "bp_1", name: "Rules", file: "AGENTS.md", content: CLOUD, source: "marketplace" });
  await pushCommand(all ? undefined : path.join(dir, "AGENTS.md"), { yes: true, visibility: "PRIVATE", ...(all ? { all } : {}) });
  expect((await loadBlueprints(dir)).blueprints[0]).toMatchObject({ source: "private", editable: true });

  write("AGENTS.md", `${LOCAL}\nMore.\n`);
  await syncCommand(undefined, {});
  expect(rows.bp_1.content).toContain("More.");
});

describe("links in the project", () => {
  let outside: string;
  const link = (target: string, name = "AGENTS.md") => fs.symlinkSync(target, path.join(dir, name));
  beforeEach(() => {
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-push-outside-"));
    fs.writeFileSync(path.join(outside, "notes.md"), "# Mine\n");
  });
  afterEach(() => fs.rmSync(outside, { recursive: true, force: true }));

  it("are skipped with a warning by push --all and by the scan for AGENTS.md files", async () => {
    link(path.join(outside, "notes.md"));
    link("web/AGENTS.md", "CLAUDE.md");
    write("web/AGENTS.md", LOCAL);
    await pushCommand(undefined, { all: true, yes: true });
    expect(uploads().map((w) => w.body.repository_path)).toEqual(["web/AGENTS.md"]);
    expect(out.join("\n")).toContain("Skipped AGENTS.md: it is a link");
    expect(out.join("\n")).toContain("Skipped CLAUDE.md: it is a link");

    write("api/AGENTS.md", LOCAL);
    prompt.mockResolvedValue({ ok: true });
    await pushCommand(undefined, { yes: true }); // finds AGENTS.md, then offers the hierarchy
    expect(uploads()).toHaveLength(3);
    expect(Object.values(rows).map((r) => r.repository_path).sort()).toEqual(["api/AGENTS.md", "web/AGENTS.md"]);
  });

  it.each([
    ["a file outside the project", () => path.join(outside, "notes.md")],
    ["a file that holds no instructions", () => ".env"],
    ["a file in .git", () => ".git/notes.md"],
  ])("to %s are pushed only after a yes in a terminal", async (_, target) => {
    write(".env", "A=b\n");
    write(".git/notes.md", "x\n");
    link(target());
    terminal(false);
    await expect(pushCommand(path.join(dir, "AGENTS.md"), { yes: true, force: true })).rejects.toThrow("exit 1");
    expect(writes).toEqual([]);
    expect(out.join("\n")).toContain(`AGENTS.md is a link to ${target().startsWith("/") ? fs.realpathSync(target()) : target()}`);

    terminal(true);
    prompt.mockResolvedValueOnce({ ok: false });
    await expect(pushCommand(path.join(dir, "AGENTS.md"), { yes: true })).rejects.toThrow("exit 1");
    expect(writes).toEqual([]);

    prompt.mockResolvedValueOnce({ ok: true });
    await pushCommand(path.join(dir, "AGENTS.md"), { yes: true });
    expect(uploads()).toHaveLength(1);
  });

  it.each([
    ["AGENTS.md", ".gemini/settings.json"],
    ["AGENTS.md", ".mcp.json"],
    [".mcp.json", ".gemini/settings.json"],
  ])("named %s to %s need an answer, because the whole file would be sent", async (name, target) => {
    write(target, '{"mcpServers":{"a":{"command":"a"}},"other":"setting"}');
    link(target, name);
    terminal(false);
    await expect(pushCommand(path.join(dir, name), { yes: true, force: true })).rejects.toThrow("exit 1");
    expect(writes).toEqual([]);
    expect(out.join("\n")).toContain(`is a link to ${target}`);
  });

  it("between two settings files that hold MCP servers need no answer, and send only the servers", async () => {
    write(".gemini/settings.json", '{"mcpServers":{"a":{"command":"a"}},"other":"setting"}');
    fs.mkdirSync(path.join(dir, ".qwen"));
    link("../.gemini/settings.json", ".qwen/settings.json");
    terminal(false);
    await pushCommand(path.join(dir, ".qwen/settings.json"), { yes: true });
    expect(uploads()).toHaveLength(1);
    expect(JSON.stringify(uploads()[0].body)).not.toContain("other");
  });

  it("to another instruction file of the project need no answer", async () => {
    write("docs/rules.md", LOCAL);
    link("docs/rules.md");
    terminal(false);
    await pushCommand(path.join(dir, "AGENTS.md"), { yes: true });
    expect(uploads()).toHaveLength(1);
  });
});

describe("a cancelled question", () => {
  // As the prompts package does on Ctrl+C: onCancel runs, then the answers so far come back
  const cancelAfter = (answers: Record<string, unknown>) =>
    prompt.mockImplementationOnce(async (_questions: unknown, options?: { onCancel?: () => unknown }) => {
      options?.onCancel?.();
      return answers;
    });

  beforeEach(() => write("AGENTS.md", LOCAL));

  it("stops a push after the name was answered", async () => {
    cancelAfter({ name: "Rules" });
    await pushCommand(path.join(dir, "AGENTS.md"), { visibility: "PUBLIC" });
    expect(writes).toEqual([]);
    expect(out.join("\n")).toContain("Push cancelled.");
  });

  it("stops a push whose name came from --name", async () => {
    cancelAfter({});
    await pushCommand(path.join(dir, "AGENTS.md"), { name: "Rules" });
    expect(writes).toEqual([]);
  });

  it("stops push --all after the hierarchy name was answered", async () => {
    prompt.mockResolvedValueOnce({ confirm: true });
    cancelAfter({ name: "Monorepo" });
    await pushCommand(undefined, { all: true });
    expect(writes).toEqual([]);
  });

  it("stops at the hierarchy question instead of going on with one file", async () => {
    write("web/AGENTS.md", LOCAL);
    cancelAfter({});
    prompt.mockResolvedValue({ name: "Rules" });
    await pushCommand(undefined, {});
    expect(writes).toEqual([]);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("still pushes one file when the hierarchy question is answered with no", async () => {
    write("web/AGENTS.md", LOCAL);
    prompt.mockResolvedValueOnce({ createHierarchy: false }).mockResolvedValueOnce({ name: "Rules" });
    await pushCommand(undefined, {});
    expect(writes.filter((w) => w.url.includes("/blueprints"))).toHaveLength(1);
  });
});

describe("a skill with more files than its SKILL.md", () => {
  const SKILL = "---\nname: pdf-tools\ndescription: Fill PDF forms\n---\nRun scripts/fill.py.\n";
  const file = ".claude/skills/pdf-tools/SKILL.md";
  const push = (options: Record<string, unknown> = {}) => pushCommand(path.join(dir, file), { yes: true, name: "PDF tools", ...options });
  const uploads = () => writes.filter((w) => w.url.includes("/blueprints")).map((w) => w.body.repository_path);
  const printed = () => out.join("\n");

  beforeEach(() => write(file, SKILL));

  it("is not pushed, and its files are named", async () => {
    write(".claude/skills/pdf-tools/scripts/fill.py", "print()\n");
    write(".claude/skills/pdf-tools/reference.md", "# Fields\n");
    await expect(push()).rejects.toThrow("exit 1");
    expect(writes).toEqual([]);
    expect(printed()).toContain(".claude/skills/pdf-tools/reference.md");
    expect(printed()).toContain(".claude/skills/pdf-tools/scripts/fill.py");
    expect(printed()).toContain("--only-skill-md");
  });

  it("is not pushed when it is already linked or its files are only in another copy", async () => {
    write(".agents/skills/pdf-tools/SKILL.md", SKILL);
    write(".agents/skills/pdf-tools/scripts/fill.py", "print()\n");
    rows.bp_1 = row(file);
    await trackBlueprint(dir, { id: "bp_1", name: "PDF tools", file, content: CLOUD, source: "private" });
    await expect(push()).rejects.toThrow("exit 1");
    expect(writes).toEqual([]);
    expect(printed()).toContain(".agents/skills/pdf-tools/scripts/fill.py");
  });

  it("is not pushed through a link when the files are beside the real SKILL.md", async () => {
    write("defs/deploy/SKILL.md", "---\nname: deploy\ndescription: Deploy\n---\nRun it.\n");
    write("defs/deploy/run.sh", "true\n");
    fs.mkdirSync(path.join(dir, ".agents/skills/deploy"), { recursive: true });
    fs.symlinkSync("../../../defs/deploy/SKILL.md", path.join(dir, ".agents/skills/deploy/SKILL.md"));
    await expect(pushCommand(path.join(dir, ".agents/skills/deploy/SKILL.md"), { yes: true })).rejects.toThrow("exit 1");
    expect(uploads()).toEqual([]);
    expect(out.join("\n")).toContain("defs/deploy/run.sh");
  });

  it("is pushed with --only-skill-md, which still names the files", async () => {
    write(".claude/skills/pdf-tools/scripts/fill.py", "print()\n");
    await push({ onlySkillMd: true });
    expect(uploads()).toEqual([file]);
    expect(printed()).toContain("scripts/fill.py");
  });

  it("is pushed without the option when the SKILL.md is alone", async () => {
    write(".claude/skills/pdf-tools/.DS_Store", "x");
    write(".agents/skills/pdf-tools/SKILL.md", SKILL);
    fs.mkdirSync(path.join(dir, ".claude/skills/pdf-tools/assets"));
    await push();
    expect(uploads()).toEqual([file]);
  });

  it("lists at most ten files", async () => {
    for (let i = 10; i < 40; i++) write(`.claude/skills/pdf-tools/f${i}.txt`, "x");
    await expect(push()).rejects.toThrow("exit 1");
    expect(printed().match(/f\d\d\.txt/g)).toHaveLength(10);
    expect(printed()).toContain("and more");
  });

  it("is left out of push --all, which pushes the rest and exits 1", async () => {
    write(".claude/skills/pdf-tools/scripts/fill.py", "print()\n");
    write("AGENTS.md", LOCAL);
    await pushCommand(undefined, { all: true, yes: true });
    expect(uploads()).toEqual(["AGENTS.md"]);
    expect(printed()).toContain(`Not pushed: ${file} has`);
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await pushCommand(undefined, { all: true, yes: true, onlySkillMd: true });
    expect(uploads()).toContain(file);
    expect(process.exitCode).toBeUndefined();
  });

  it("has its other files named when sync pushes the SKILL.md", async () => {
    await push();
    write(".claude/skills/pdf-tools/scripts/fill.py", "print()\n");
    write(file, `${SKILL}Then check the result.\n`);
    await syncCommand(undefined, {});
    expect(writes.at(-1)!.method).toBe("PUT");
    expect(printed()).toContain("without: .claude/skills/pdf-tools/scripts/fill.py");
  });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// `lynxp wizard --yes` answers the wizard's questions with defaults. It does not
// replace a file that is already there: that takes --force.

vi.mock("../../cli/src/config.js", () => ({
  isAuthenticated: () => false,
  getToken: () => undefined,
  getApiUrl: () => "https://lynxprompt.test",
  getUser: () => undefined,
}));

// Mock prompts as the root resolves it (CI) and as cli/ resolves it locally
const prompt = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("prompts", () => ({ default: prompt }));
vi.mock("../../cli/node_modules/prompts/index.js", () => ({ default: prompt }));

vi.mock("ora", () => ({
  default: () => {
    const s = { start: () => s, stop: () => s, succeed: () => s, fail: () => s, text: "" };
    return s;
  },
}));

// Non-literal path so the root tsc does not type-check cli/ (see cli-push-sensitive.test.ts)
const WIZARD = "../../cli/src/commands/wizard";
let wizardCommand: (options: Record<string, unknown>) => Promise<void>;
beforeAll(async () => {
  ({ wizardCommand } = await import(/* @vite-ignore */ WIZARD));
}, 60_000);

const OWN = "# Written by hand\n\nKeep me.\n";
let dir: string;
let out: string[];
const file = (name: string) => path.join(dir, name);
const read = (name: string) => fs.readFileSync(file(name), "utf-8");

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-wizard-yes-"));
  out = [];
  process.exitCode = undefined;
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("lynxp wizard --yes and files that exist", () => {
  it("keeps the file, says so and exits 1, but writes the ones that are missing", async () => {
    fs.writeFileSync(file("AGENTS.md"), OWN);
    await wizardCommand({ yes: true, name: "demo", format: "agents,claude" });
    expect(read("AGENTS.md")).toBe(OWN);
    expect(read("CLAUDE.md")).toContain("@AGENTS.md");
    expect(out.join("\n")).toContain("Use --force to replace it");
    expect(process.exitCode).toBe(1);
  });

  it("replaces it with --force", async () => {
    fs.writeFileSync(file("AGENTS.md"), OWN);
    await wizardCommand({ yes: true, force: true, name: "demo" });
    expect(read("AGENTS.md")).not.toContain("Keep me.");
    expect(process.exitCode).toBeUndefined();
  });

  it("does not write through a link out of the project, whether its file exists or not", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lp-wizard-outside-"));
    try {
      fs.symlinkSync(path.join(outside, "new"), file("AGENTS.md"));
      await wizardCommand({ yes: true, force: true, name: "demo" });
      fs.rmSync(file("AGENTS.md"));
      fs.writeFileSync(path.join(outside, "old"), OWN);
      fs.symlinkSync(path.join(outside, "old"), file("AGENTS.md"));
      await wizardCommand({ yes: true, force: true, name: "demo" });
      expect(fs.readdirSync(outside)).toEqual(["old"]);
      expect(fs.readFileSync(path.join(outside, "old"), "utf-8")).toBe(OWN);
      expect(process.exitCode).toBe(1);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("can run twice when the result is the same", async () => {
    await wizardCommand({ yes: true, name: "demo" });
    const first = read("AGENTS.md");
    await wizardCommand({ yes: true, name: "demo" });
    expect(read("AGENTS.md")).toBe(first);
    expect(process.exitCode).toBeUndefined();
  });
});

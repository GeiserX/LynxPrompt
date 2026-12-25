// @vitest-environment node
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Root, sha256, untilWritten, type Write } from "../../packages/client/src/files";
import { get, put, tree } from "./serve";

// The one place that writes files. It runs on Linux, macOS and Windows.

const hook = vi.hoisted(() => ({ rename: null as null | ((to: string) => void), real: null as null | ((path: string) => string | undefined) }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const realpathSync = Object.assign((path: string) => real.realpathSync(path), { native: (path: string) => hook.real?.(path) ?? real.realpathSync.native(path) });
  return { ...real, realpathSync, renameSync: (from: string, to: string) => { hook.rename?.(to); real.renameSync(from, to); } };
});

const windows = process.platform === "win32";
let base: string, project: string, outside: string, root: Root;
const write = (path: string, text: string, before: string | null = null, executable = false): Write => ({ path, data: Buffer.from(text), executable, before: before === null ? null : sha256(Buffer.from(before)) });
const code = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return "none";
};
const folderLink = (to: string, at: string) => fs.symlinkSync(to, at, windows ? "junction" : "dir");

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-files-")));
  [project, outside] = [join(base, "project"), join(base, "outside")];
  put(outside, { "SKILL.md": "outside" });
  fs.mkdirSync(project);
  root = Root.project(project);
});
afterEach(() => {
  hook.rename = hook.real = null;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("the file writer", () => {
  it("makes folders, keeps every byte, and leaves nothing else behind", () => {
    root.write([write("a/b/one.md", "one\r\ntwo\r\n"), write("a/run.sh", "echo\n", null, true)], [], write(".lynxprompt/items.json", "{}"));
    expect(tree(project)).toEqual({ ".lynxprompt/items.json": "{}", "a/b/one.md": "one\r\ntwo\r\n", "a/run.sh": "echo\n" });
    if (!windows) expect(fs.statSync(join(project, "a/run.sh")).mode & 0o111).not.toBe(0);
  });

  it("keeps the permissions of a file and changes only the execute bit", () => {
    if (windows) return;
    put(project, { "a.md": "old" });
    fs.chmodSync(join(project, "a.md"), 0o640);
    root.write([write("a.md", "new", "old")]);
    expect(fs.statSync(join(project, "a.md")).mode & 0o777).toBe(0o640);
    root.write([write("a.md", "new", "new", true)]);
    expect(fs.statSync(join(project, "a.md")).mode & 0o777).toBe(0o750);
  });

  it("never goes through a linked folder", () => {
    folderLink(outside, join(project, "linked"));
    expect(code(() => root.write([write("fine.md", "x"), write("linked/SKILL.md", "x", "outside")]))).toBe("link_refused");
    expect(code(() => root.read("linked/SKILL.md"))).toBe("link_refused");
    expect(code(() => root.list("linked"))).toBe("link_refused");
    expect(get(outside, "SKILL.md")).toBe("outside");
    expect(fs.existsSync(join(project, "fine.md"))).toBe(false);
    expect(fs.lstatSync(join(project, "linked")).isSymbolicLink()).toBe(true);
  });

  it("refuses a linked file and one with a second hard link, and leaves both as they are", () => {
    fs.linkSync(join(outside, "SKILL.md"), join(project, "hard.md"));
    expect(code(() => root.write([write("hard.md", "x", "outside")]))).toBe("link_refused");
    if (!windows) {
      fs.symlinkSync(join(outside, "SKILL.md"), join(project, "soft.md"));
      expect(code(() => root.write([write("soft.md", "x", "outside")]))).toBe("link_refused");
      expect(code(() => root.read("soft.md"))).toBe("link_refused");
      expect(fs.readlinkSync(join(project, "soft.md"))).toBe(join(outside, "SKILL.md"));
    }
    expect(get(outside, "SKILL.md")).toBe("outside");
  });

  it("writes nothing when one file changed since the plan was made", () => {
    put(project, { "b.md": "other" });
    expect(code(() => root.write([write("new/a.md", "a"), write("b.md", "b", "old")]))).toBe("changed_meanwhile");
    expect(code(() => root.write([write("new/a.md", "a"), write("b.md", "b")]))).toBe("changed_meanwhile");
    expect(tree(project)).toEqual({ "b.md": "other" });
    expect(fs.existsSync(join(project, "new"))).toBe(false);
  });

  it("names the files that are done when it fails in the middle, and leaves whole files", () => {
    put(project, { "a.md": "old a", "b.md": "old b", "gone.md": "gone" });
    hook.rename = (to) => { if (to.endsWith("b.md")) throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
    let got: { line?: string; details?: unknown } = {};
    try {
      root.write([write("a.md", "new a", "old a"), write("b.md", "new b", "old b")], [{ path: "gone.md", before: sha256(Buffer.from("gone")) }], write("items.json", "{}"));
    } catch (error) {
      got = error as typeof got;
    }
    expect(got.details).toEqual({ done: ["a.md"] });
    expect(got.line).toContain("The disk is full (ENOSPC). 1 file is in place already: a.md.");
    expect(tree(project)).toEqual({ "a.md": "new a", "b.md": "old b", "gone.md": "gone" });
  });

  it("removes a file and the folders that it leaves empty, before the last file", () => {
    put(project, { "s/keep.md": "k", "s/x/y/gone.md": "g" });
    const order: boolean[] = [];
    hook.rename = () => order.push(fs.existsSync(join(project, "s/x/y/gone.md")));
    root.write([write("s/new.md", "n")], [{ path: "s/x/y/gone.md", before: sha256(Buffer.from("g")) }], write("items.json", "{}"));
    expect(order).toEqual([true, false]);
    expect(fs.readdirSync(join(project, "s")).sort()).toEqual(["keep.md", "new.md"]);
  });

  it("sees a file with other capitals where the disk does", () => {
    put(project, { "agents.md": "mine" });
    if (!fs.existsSync(join(project, "AGENTS.md"))) return;
    expect(code(() => root.write([write("AGENTS.md", "x")]))).toBe("changed_meanwhile");
    expect(get(project, "agents.md")).toBe("mine");
  });

  it("takes no short name that Windows gives to a folder", () => {
    // LONGFO~1 and longfolder are one folder there, and the rules know only one of the names
    put(project, { "LONGFO~1/AGENTS.md": "mine" });
    hook.real = (path) => (path.endsWith("LONGFO~1") ? join(project, "longfolder") : undefined);
    expect([code(() => root.read("LONGFO~1/AGENTS.md")), code(() => root.write([write("LONGFO~1/new.md", "x")]))]).toEqual(["link_refused", "link_refused"]);
  });

  it.skipIf(windows)("lets nobody else read a file before it is in place", () => {
    const modes: number[] = [];
    const slow = { ...write("AGENTS.md", "x"), get data() { modes.push(fs.statSync(join(project, fs.readdirSync(project)[0])).mode & 0o777); return Buffer.from("x"); } };
    root.write([slow]);
    expect(modes).toEqual([0o600]);
  });

  it("writes a path that is longer than old Windows programs take", () => {
    const path = `${Array.from({ length: 6 }, (_, i) => `${i}${"long".repeat(12)}`).join("/")}/file.md`;
    expect(join(project, path).length).toBeGreaterThan(300);
    root.write([write(path, "deep")]);
    expect(String(root.read(path)!.data)).toBe("deep");
  });

  it("says that a folder cannot be written", () => {
    if (windows || process.getuid?.() === 0) return;
    fs.chmodSync(project, 0o500);
    try {
      expect(() => root.write([write("a.md", "a")])).toThrow(/cannot be written \(EACCES\).*Nothing was changed/);
    } finally {
      fs.chmodSync(project, 0o700);
    }
  });

  it("lists plain files, names junk, and does not see its own unfinished files", () => {
    put(project, { "s/SKILL.md": "x", "s/.DS_Store": "x", "s/.git/config": "x", "s/.lynxp-0123456789abcdef.tmp": "x" });
    expect(root.list("s")).toEqual({ files: ["SKILL.md"], junk: [".DS_Store", ".git"] });
    folderLink(outside, join(project, "s", "away"));
    expect(code(() => root.list("s"))).toBe("link_refused");
  });

  it("finishes the update that runs when Ctrl-C arrives", async () => {
    if (windows) return;
    const { stopped } = await untilWritten(() => {
      process.kill(process.pid, "SIGINT");
      root.write([write("a.md", "a"), write("b.md", "b")]);
    });
    expect(stopped).toBe(true);
    expect(tree(project)).toEqual({ "a.md": "a", "b.md": "b" });
  });
});

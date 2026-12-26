// @vitest-environment node
import * as fs from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Root, sha256, untilWritten, type Write } from "../../packages/client/src/files";
import { planAt } from "../../packages/client/src/plan";
import { endedPid, get, lockName, put, tree } from "./serve";

// The one place that writes files. It runs on Linux, macOS and Windows.

const hook = vi.hoisted(() => ({ rename: null as null | ((to: string) => void), real: null as null | ((path: string) => string | undefined), noProc: false }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const realpathSync = Object.assign((path: string) => real.realpathSync(path), { native: (path: string) => hook.real?.(path) ?? real.realpathSync.native(path) });
  const readlinkSync = (path: string) => {
    if (hook.noProc) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return real.readlinkSync(path);
  };
  return { ...real, realpathSync, readlinkSync, renameSync: (from: string, to: string) => { hook.rename?.(to); real.renameSync(from, to); } };
});

const windows = process.platform === "win32";
let base: string, project: string, outside: string, root: Root;
const was = (text: string, executable = false) => ({ sha256: sha256(Buffer.from(text)), executable });
const write = (path: string, text: string, before: string | null = null, executable = false): Write => ({ path, data: Buffer.from(text), executable, before: before === null ? null : was(before) });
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
  hook.noProc = false;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("the file writer", () => {
  it("makes folders, keeps every byte, and leaves nothing else behind", () => {
    root.write([write("a/b/one.md", "one\r\ntwo\r\n"), write("a/run.sh", "echo\n", null, true)], [], () => write(".lynxprompt/items.json", "{}"));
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
      root.write([write("a.md", "new a", "old a"), write("b.md", "new b", "old b")], [{ path: "gone.md", before: was("gone") }], () => write("items.json", "{}"));
    } catch (error) {
      got = error as typeof got;
    }
    expect(got.details).toEqual({ done: ["a.md"] });
    expect(got.line).toContain("The disk is full (ENOSPC). 1 file was changed already: a.md.");
    expect(tree(project)).toEqual({ "a.md": "new a", "b.md": "old b", "gone.md": "gone" });
  });

  it("removes a file and the folders that it leaves empty, before the last file", () => {
    put(project, { "s/keep.md": "k", "s/x/y/gone.md": "g" });
    const order: boolean[] = [];
    hook.rename = () => order.push(fs.existsSync(join(project, "s/x/y/gone.md")));
    root.write([write("s/new.md", "n")], [{ path: "s/x/y/gone.md", before: was("g") }], () => write("items.json", "{}"));
    expect(order).toEqual([true, false]);
    expect(fs.readdirSync(join(project, "s")).sort()).toEqual(["keep.md", "new.md"]);
  });

  it("sees a file with other capitals where the disk does", () => {
    put(project, { "agents.md": "mine" });
    if (!fs.existsSync(join(project, "AGENTS.md"))) return;
    expect(code(() => root.write([write("AGENTS.md", "x")]))).toBe("changed_meanwhile");
    expect(get(project, "agents.md")).toBe("mine");
  });

  it("stays below its folder, whatever a path says", () => {
    const home = Root.user(project);
    for (const path of ["~/../outside/SKILL.md", "~/a/../../outside/SKILL.md", "~/./a", "~//a", "~/"]) {
      expect([code(() => home.read(path)), code(() => home.write([write(path, "x", "outside")])), code(() => home.list(path))], path).toEqual(["no_place", "no_place", "no_place"]);
    }
    expect(code(() => root.read("../outside/SKILL.md"))).toBe("no_place");
    expect(get(outside, "SKILL.md")).toBe("outside");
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
      expect(() => root.write([write("a.md", "a")])).toThrow(/cannot be written \(EACCES\).*No file was changed/);
    } finally {
      fs.chmodSync(project, 0o700);
    }
  });

  it.skipIf(windows)("sees an execute bit that changed since the plan was made", () => {
    put(project, { "a.md": "a", "gone.md": "gone" });
    for (const path of ["a.md", "gone.md"]) {
      fs.chmodSync(join(project, path), 0o755);
      expect(code(() => root.write([write("a.md", "new", "a")], [{ path: "gone.md", before: was("gone") }])), path).toBe("changed_meanwhile");
      expect(tree(project)).toEqual({ "a.md": "a", "gone.md": "gone" });
      fs.chmodSync(join(project, path), 0o644);
    }
  });

  it("gives a file and its folder other capitals, and keeps what lies beside it", () => {
    put(project, { "docs/log.txt": "old", "docs/own.txt": "own" });
    // On other disks these are two files, and the plan has a write and a removal
    if (!fs.existsSync(join(project, "Docs/Log.txt"))) return;
    root.write([{ ...write("Docs/Log.txt", "new", "old"), from: "docs/log.txt" }]);
    expect(tree(project)).toEqual({ "Docs/Log.txt": "new", "Docs/own.txt": "own" });
  });

  it("keeps a file apart from one whose folder differs in capitals, where the disk does", () => {
    put(project, { "s/Docs/a": "a" });
    if (fs.existsSync(join(project, "s/docs"))) return;
    put(project, { "s/docs/a": "own" });
    const entry = (path: string, text: string) => ({ path, size: text.length, sha256: was(text).sha256, executable: false });
    const plan = planAt(root, "skill", "s", [entry("Docs/a", "a")], [{ path: "docs", data: Buffer.from("n"), executable: false }], [entry("docs", "n")]);
    expect([plan.inTheWay, plan.removals.map((r) => r.path)]).toEqual([["s/docs/a"], ["s/Docs/a"]]);
    expect(code(() => root.write(plan.writes, plan.removals))).toBe("in_the_way");
    expect(tree(project)).toEqual({ "s/Docs/a": "a", "s/docs/a": "own" });
  });

  it("turns a file into a folder and back, and finishes after a stop in the middle", () => {
    const [notes, a, b] = [{ path: "s/notes", before: was("n") }, { path: "s/notes/a", before: was("a") }, { path: "s/notes/b/c", before: was("c") }];
    put(project, { "s/notes": "n" });
    expect(code(() => root.write([write("s/notes/a", "a")]))).toBe("in_the_way");
    const failAt = (name: string) => { hook.rename = (to) => { if (to.endsWith(name)) throw Object.assign(new Error("full"), { code: "ENOSPC" }); }; };
    failAt("c");
    expect(code(() => root.write([write("s/notes/a", "a"), write("s/notes/b/c", "c")], [notes]))).toBe("not_written");
    expect(tree(project)).toEqual({ "s/notes/a": "a" });
    hook.rename = null;
    root.write([write("s/notes/b/c", "c")]);
    expect(tree(project)).toEqual({ "s/notes/a": "a", "s/notes/b/c": "c" });

    // A file that the caller did not name stays, and stops it
    put(project, { "s/notes/.git/own": "own" });
    expect(code(() => root.write([write("s/notes", "n")], [a, b]))).toBe("in_the_way");
    expect(Object.keys(tree(project))).toEqual(["s/notes/.git/own", "s/notes/a", "s/notes/b/c"]);
    fs.rmSync(join(project, "s/notes/.git"), { recursive: true });
    failAt("notes");
    expect(code(() => root.write([write("s/notes", "n")], [a, b]))).toBe("not_written");
    hook.rename = null;
    root.write([write("s/notes", "n")]);
    expect(tree(project)).toEqual({ "s/notes": "n" });
  });

  it("looks at every file again right before its own change", () => {
    put(project, { "a.md": "a", "b.md": "b", "gone.md": "gone" });
    const late = (path: string) => { hook.rename = (to) => { if (to.endsWith("a.md")) put(project, { [path]: "late" }); }; };
    const run = () => {
      try {
        root.write([write("a.md", "a2", get(project, "a.md")), write("b.md", "b2", "b")], [{ path: "gone.md", before: was("gone") }], () => write("items.json", "{}"));
      } catch (error) {
        return [(error as { code: string }).code, (error as { details: unknown }).details];
      }
    };
    late("b.md");
    expect(run()).toEqual(["changed_meanwhile", { done: ["a.md"] }]);
    expect(tree(project)).toEqual({ "a.md": "a2", "b.md": "late", "gone.md": "gone" });
    put(project, { "b.md": "b" });
    late("gone.md");
    expect(run()).toEqual(["changed_meanwhile", { done: ["a.md", "b.md"] }]);
    expect(tree(project)).toEqual({ "a.md": "a2", "b.md": "b2", "gone.md": "late" });
  });

  it("removes no temporary file that it did not make", () => {
    const own = "s/notes/.lynxp-0123456789abcdef.tmp";
    put(project, { "s/notes/a": "a", [own]: "mine" });
    let got: { code?: string; line?: string } = {};
    try {
      root.write([write("s/notes", "n")], [{ path: "s/notes/a", before: was("a") }]);
    } catch (error) {
      got = error as typeof got;
    }
    expect([got.code, got.line?.includes(own), got.line?.includes("Look at it before you delete it")]).toEqual(["in_the_way", true, true]);
    expect(tree(project)).toEqual({ "s/notes/a": "a", [own]: "mine" });
  });

  it("lists plain files, and names junk and what a stopped command left", () => {
    put(project, { "s/SKILL.md": "x", "s/.DS_Store": "x", "s/.git/config": "x", "s/.lynxp-0123456789abcdef.tmp": "x" });
    expect(root.list("s")).toEqual({ files: ["SKILL.md"], folders: [], junk: [".DS_Store", ".git", ".lynxp-0123456789abcdef.tmp"] });
    folderLink(outside, join(project, "s", "away"));
    expect(code(() => root.list("s"))).toBe("link_refused");
  });

  describe("holds the folder while it writes", () => {
    const locks = join(".lynxprompt");
    const lock = (name: string) => put(project, { [`.lynxprompt/${name}`]: "" });
    const update = async () => {
      const start = performance.now();
      const error = await root.alone(() => root.write([write("a.md", "a")])).then(() => null, (e) => e as { code: string; line: string });
      return { got: error?.code ?? "none", line: error?.line, ms: performance.now() - start };
    };

    it("and leaves nothing of that behind", async () => {
      const there: string[][] = [];
      hook.rename = () => there.push(fs.readdirSync(join(project, locks)));
      expect(await update()).toMatchObject({ got: "none" });
      expect(there).toEqual([[expect.stringMatching(/^\.lock-/)]]);
      expect(tree(project)).toEqual({ "a.md": "a" });
      expect(fs.existsSync(join(project, locks))).toBe(false);
    });

    it("waits for another command", async () => {
      const held = lockName(process.pid);
      lock(held);
      setTimeout(() => fs.rmSync(join(project, locks, held)), 300);
      const { got, ms } = await update();
      expect([got, ms > 250]).toEqual(["none", true]);
    });

    it.each([
      ["a process that lives", async () => lockName(process.pid)], ["another computer", async () => lockName(1, "another machine")],
      // The same host name, and nobody here can tell whether that process has ended
      ...(process.platform === "linux" ? [["another container", async () => lockName(await endedPid(), hostname())] as const] : []),
    ] as [string, () => Promise<string>][])("takes no lock from %s, however old it is", async (_, name) => {
      const held = await name();
      lock(held);
      const made = new Date(Date.now() - 48 * 3_600_000);
      fs.utimesSync(join(project, locks, held), made, made);
      // The clock of the day goes back while it waits
      const now = vi.spyOn(Date, "now").mockImplementation(() => 0);
      const { got, line, ms } = await update().finally(() => now.mockRestore());
      expect([got, ms > 4_000, ms < 9_000]).toEqual(["busy", true, true]);
      for (const part of [held, made.toISOString(), "delete that file"]) expect(line).toContain(part);
      expect(tree(project)).toEqual({ [`${locks}/${held}`]: "" });
    }, 20_000);

    it("takes a folder with the name of a lock for no lock", async () => {
      const folder = lockName(1, "another machine");
      put(project, { [`${locks}/${folder}/x`]: "" });
      const made = new Date(Date.now() - 2 * 3_600_000);
      fs.utimesSync(join(project, locks, folder), made, made);
      expect(await update()).toMatchObject({ got: "none" });
      expect(tree(project)).toEqual({ [`${locks}/${folder}/x`]: "", "a.md": "a" });
    });

    it("clears no lock when Linux does not tell which processes belong together", async () => {
      const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
      hook.noProc = true;
      try {
        // Two commands, and the first one was killed
        const command = async () => {
          vi.resetModules();
          return (await import("../../packages/client/src/lock")).tryLock(project);
        };
        expect(await command()).toHaveProperty("release");
        const [left] = fs.readdirSync(project);
        fs.renameSync(join(project, left), join(project, left.replace(`-${process.pid}-`, `-${await endedPid()}-`)));
        expect(await command()).toMatchObject({ text: expect.stringContaining("a command on another computer") });
        expect(fs.readdirSync(project)).toHaveLength(1);
      } finally {
        platform.mockRestore();
      }
    });

    it("does not wait for a command that has ended", async () => {
      lock(lockName(await endedPid()));
      const { got, ms } = await update();
      expect([got, ms < 1_000]).toEqual(["none", true]);
      expect(fs.readdirSync(join(project, locks))).toEqual([]);
    });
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

// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// The mode of each file right after its text is written
const written = vi.hoisted(() => [] as number[]);
vi.mock("node:fs/promises", async (actual) => {
  const real = await actual<typeof import("node:fs/promises")>();
  const writeFile = async (...args: Parameters<typeof real.writeFile>) => {
    await real.writeFile(...args);
    written.push((await real.stat(args[0] as string)).mode & 0o777);
  };
  return { ...real, writeFile };
});

// Every file the CLI writes goes through one helper, which replaces the file
// instead of writing into it.
const MODULE = "../../cli/src/utils/replace-file";
let replaceFile: (file: string, text: string) => Promise<void>;
let dir: string;
const at = (name: string) => path.join(dir, name);
const read = (name: string) => fs.readFileSync(at(name), "utf-8");

beforeEach(async () => {
  ({ replaceFile } = await import(/* @vite-ignore */ MODULE));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-replace-"));
});
afterEach(() => {
  fs.chmodSync(dir, 0o755);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("replaceFile", () => {
  it("leaves another hard link of the file as it was", async () => {
    fs.writeFileSync(at("other"), "old");
    fs.linkSync(at("other"), at("AGENTS.md"));
    await replaceFile(at("AGENTS.md"), "new");
    expect([read("AGENTS.md"), read("other")]).toEqual(["new", "old"]);
  });

  it("keeps the mode, and leaves no other file behind", async () => {
    fs.writeFileSync(at("a"), "old");
    fs.chmodSync(at("a"), 0o640);
    await replaceFile(at("a"), "new");
    expect(fs.statSync(at("a")).mode & 0o777).toBe(0o640);
    await replaceFile(at("b"), "new");
    expect(fs.readdirSync(dir).sort()).toEqual(["a", "b"]);
  });

  it("writes through a symlink, which stays one", async () => {
    fs.writeFileSync(at("AGENTS.md"), "old");
    fs.symlinkSync("AGENTS.md", at("CLAUDE.md"));
    await replaceFile(at("CLAUDE.md"), "new");
    expect(read("AGENTS.md")).toBe("new");
    expect(fs.lstatSync(at("CLAUDE.md")).isSymbolicLink()).toBe(true);
  });

  it("creates the file a dangling symlink names, and keeps the link", async () => {
    fs.mkdirSync(at("out"));
    fs.symlinkSync("out/generated.md", at("middle.md"));
    fs.symlinkSync("middle.md", at("merged.md"));
    await replaceFile(at("merged.md"), "new");
    expect(fs.readFileSync(at("out/generated.md"), "utf-8")).toBe("new");
    expect(fs.lstatSync(at("merged.md")).isSymbolicLink()).toBe(true);

    fs.symlinkSync("loop", at("loop"));
    await expect(replaceFile(at("loop"), "new")).rejects.toThrow("too many links");
  });

  it("takes a file name close to the longest one a disk allows", async () => {
    const name = `${"界".repeat(80)}.md`;
    await replaceFile(at(name), "new");
    expect(read(name)).toBe("new");
  });

  it("never lets others read the new text of a private file", async () => {
    fs.writeFileSync(at("a"), "old", { mode: 0o600 });
    written.length = 0;
    await replaceFile(at("a"), "new");
    expect(written).toEqual([0o600]);
    expect(fs.statSync(at("a")).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.getuid?.() === 0)("writes in place where the folder takes no new file, but not into a file with two links", async () => {
    fs.mkdirSync(at("d"));
    fs.writeFileSync(at("d/one"), "old");
    fs.writeFileSync(at("other"), "old");
    fs.linkSync(at("other"), at("d/two"));
    fs.chmodSync(at("d"), 0o555);
    try {
      await replaceFile(at("d/one"), "new");
      await expect(replaceFile(at("d/two"), "new")).rejects.toThrow();
      expect([read("d/one"), read("other")]).toEqual(["new", "old"]);
    } finally {
      fs.chmodSync(at("d"), 0o755);
    }
  });
});

it("no other CLI code writes a file", () => {
  const src = path.resolve(__dirname, "../../cli/src");
  const writers = (fs.readdirSync(src, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copyFile|copyFileSync)\(/.test(fs.readFileSync(path.join(src, f), "utf-8")))
    .map((f) => f.split(path.sep).join("/"));
  expect(writers).toEqual(["utils/replace-file.ts"]);
});

// @vitest-environment node
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  byBytes, checkKind, decodeUtf8, editFiles, frontmatter, isJunk, kindRule, LIMITS, manifestOf, manifestText, mayInstall, openZip, pathRule, readManifest, readZip, Refused, setProblems, writeZip, ZipWriter,
  type FileContent, type Manifest, type PathProblem,
} from "../../packages/core/src";
import { buildZip } from "../../spec/archive-build.mjs";
import { steps } from "../../packages/core/src/lines";
import archive from "../../spec/archive.json";
import installPaths from "../../spec/install-paths.json";
import kinds from "../../spec/kinds.json";
import limits from "../../spec/limits.json";
import manifests from "../../spec/manifest.json";
import paths from "../../spec/paths.json";
import * as reference from "../spec/reference";

const spec = { archive, installPaths, kinds, limits, manifests, paths } as Record<string, any>;
const file = (path: string, data: string | Uint8Array = "", executable = false): FileContent => ({ path, data: Buffer.from(data as string), executable });
const byPath = (list: PathProblem[]) => [...list].sort((a, b) => byBytes(a.path, b.path));
function result(run: () => unknown) {
  try {
    return { value: run() };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { error: error.code, details: error.details };
  }
}

it("takes every number from limits.json", () => {
  for (const [key, l] of Object.entries(spec.limits.limits as Record<string, any>)) expect(LIMITS[key as keyof typeof LIMITS], key).toBe(l.value);
});

describe("paths.json", () => {
  const make = (c: any): string => c.path ?? (c.utf16 && String.fromCharCode(...c.utf16)) ?? c.segments.map((s: any) => s.repeat.repeat(s.times)).join("/");

  it("accepts and refuses single paths", () => {
    for (const p of [...spec.paths.accepted, ...spec.paths.acceptedGenerated.map(make)]) expect(pathRule(p), p).toBeNull();
    for (const c of [...spec.paths.refused, ...spec.paths.refusedGenerated]) expect(pathRule(make(c)), make(c)).toBe(c.rule);
    for (const c of spec.paths.refusedBytes) expect(decodeUtf8(Buffer.from(c.hex, "hex")), c.hex).toBeNull();
  });

  it("judges sets", () => {
    for (const c of spec.paths.sets) expect(byPath(setProblems(c.paths)), c.paths.join()).toEqual(byPath(c.refused));
  });

  it("judges a set like the plain comparison of all its folders", () => {
    let seed = 1;
    const below = (n: number) => Math.floor(((seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647) * n);
    const one = <T>(of: T[]) => of[below(of.length)];
    // Names that become one name, by case or by normal form, and names next to them
    const names = ["a", "A", "b", "ss", "ß", "ẞ", "σ", "ς", "Σ", "aΣ", "é", "e\u0301", "\u0301", "\u0338", "i\u0307", "İ", "\u0345", ""];
    const seen: Record<string, number> = {};
    for (let i = 0; i < 20_000; i++) {
      const paths = Array.from({ length: 2 + below(4) }, () => Array.from({ length: 1 + below(3) }, () => one(names) + one(["", "", "x", "Σ"])).join("/"));
      const got = setProblems(paths);
      expect(byPath(got), JSON.stringify(paths)).toEqual(byPath(reference.setProblems(paths)));
      for (const { rule } of got) seen[rule] = (seen[rule] ?? 0) + 1;
    }
    for (const rule of ["path_duplicate", "path_file_and_folder", "path_collision"]) expect(seen[rule], rule).toBeGreaterThan(200);
  });

  it("judges a set in work that grows with the length of its paths only", () => {
    // As deep as a path can be. A comparison of whole folders normalizes the start of each path hundreds of times
    const paths = Array.from({ length: 100 }, (_, i) => `d${i}/${"a/".repeat(500)}b`);
    const normalized = vi.spyOn(String.prototype, "normalize");
    expect(setProblems(paths)).toEqual([]);
    const characters = normalized.mock.contexts.reduce((sum: number, text) => sum + String(text).length, 0);
    normalized.mockRestore();
    expect(characters).toBeLessThan(10 * paths.join("").length);
  });

  it.each(spec.paths.edits.cases as any[])("edit $base - $deleted + $zip", (c) => {
    const got = result(() => editFiles(c.base.map((p: string) => file(p)), c.deleted, c.zip.map((p: string) => file(p))).map((f) => f.path));
    if (c.result) expect(got).toEqual({ value: c.result });
    else if (c.editRefused) expect(got).toEqual({ error: "edit_refused", details: c.editRefused });
    else expect(got).toEqual({ error: "path_refused", details: { paths: c.refused } });
  });

  it("holds an edit to the limits of the version that results", () => {
    for (const c of spec.paths.edits.limits.cases) {
      const base = Array.from({ length: c.base.files }, (_, i) => file(`f${i + 1}.md`, Buffer.alloc(c.base.bytesEach)));
      const got = result(() => {
        const files = editFiles(base, c.deleted, c.zip.map((f: any) => file(f.path, Buffer.alloc(f.size))));
        return { files: files.length, bytes: files.reduce((n, f) => n + f.data.length, 0) };
      });
      expect(got).toEqual(c.refused ? { error: "limit_exceeded", details: c.refused } : { value: c.result });
    }
  });

  it("takes the uploaded bytes, and keeps the others", () => {
    const got = editFiles([file("a.md", "old"), file("b.md", "keep", true)], [], [file("a.md", "new")]);
    expect(got.map((f) => [f.path, String(f.data), f.executable])).toEqual([["a.md", "new", false], ["b.md", "keep", true]]);
  });

  it("judges the uploaded files of an edit like the ones of a zip", () => {
    const edit = (...names: string[]) => result(() => editFiles([file("SKILL.md")], [], names.map((n) => file(n))));
    expect(edit("../up.md", "a.md", "b.")).toEqual({ error: "path_refused", details: { paths: [{ path: "../up.md", rule: "path_dot_segment" }, { path: "b.", rule: "path_trailing_dot_or_space" }] } });
    expect(edit("b/.DS_Store", ".git/config")).toEqual({ error: "junk_files", details: { paths: [".git/config", "b/.DS_Store"] } });
    expect(edit("a.md", "a.md")).toEqual({ error: "path_refused", details: { paths: [{ path: "a.md", rule: "path_duplicate" }] } });
  });

  it("knows junk", () => {
    expect(spec.paths.junk.junk.filter((p: string) => !isJunk(p))).toEqual([]);
    expect(spec.paths.junk.notJunk.filter(isJunk)).toEqual([]);
  });
});

describe("archive.json", () => {
  it.each(spec.archive.cases as any[])("$name", (c) => {
    const zip: Buffer = c.bytesHex ? Buffer.from(c.bytesHex, "hex") : buildZip(c.recipe);
    const got = result(() => {
      const files = readZip(zip, c.use);
      if (c.kind) checkKind(c.kind, files);
      return files;
    }) as any;
    if (c.expect.error) return expect(got).toEqual({ error: c.expect.error, details: c.expect.details });
    expect(got.error).toBeUndefined();
    if (c.expect.files) expect(got.value.map(({ path, executable }: FileContent) => ({ path, executable }))).toEqual(c.expect.files);
    if (c.expect.fileCount) expect(got.value).toHaveLength(c.expect.fileCount);
    if (c.expect.unpackedBytes) expect(got.value.reduce((n: number, f: FileContent) => n + f.data.length, 0)).toBe(c.expect.unpackedBytes);
  });

  it("never holds more than the limit of a file that unpacks large", () => {
    const [entry] = openZip(buildZip({ entries: [{ name: "big.bin", repeat: { byte: 0, times: 50_000_000 }, method: "deflate", claimSize: 1 }] }));
    const before = process.memoryUsage().arrayBuffers;
    expect(entry.unpack(1_000_000)).toBeNull();
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(10_000_000);
  });

  it("writes what it reads: manifest order, modes, bytes, and always the same zip", () => {
    const files = [file("ｚ.md", "w"), file("run.sh", "echo ok\n", true), file("empty", ""), file("docs/a.md", "a".repeat(5000)), file("🚀.md", "r")];
    const zip = writeZip(files);
    expect(writeZip([...files].reverse()).equals(zip)).toBe(true);
    const got = readZip(zip, "edit");
    expect(got.map((f) => f.path)).toEqual(["docs/a.md", "empty", "run.sh", "ｚ.md", "🚀.md"]);
    expect(manifestText(manifestOf(got))).toBe(manifestText(manifestOf(files)));
  });

  it("reads no zip whose comment holds another zip", () => {
    const [one, two] = [["a.md"], ["a.md", "b.md"]].map((names) => buildZip({ entries: names.map((name) => ({ name, text: "a" })) }));
    const commented = (zip: Buffer, comment: Buffer) => {
      const copy = Buffer.concat([zip, comment]);
      copy.writeUInt16LE(comment.length, zip.length - 2);
      return result(() => readZip(copy, "create").map((f) => f.path));
    };
    for (const [outer, inner] of [[one, two], [two, one]]) {
      for (const tail of ["", "!"]) expect(commented(outer, Buffer.concat([inner, Buffer.from(tail)]))).toEqual({ error: "archive_refused", details: { rule: "not_a_zip" } });
    }
    expect(commented(two, Buffer.from("PK, made by hand".repeat(4000)))).toEqual({ value: ["a.md", "b.md"] });
  });

  it("refuses an end record that says something else than its ZIP64 record", () => {
    const zip = buildZip({ zip64: true, entries: [{ name: "a.md", text: "a" }] });
    const end = zip.length - 22;
    const real = [0, 0, 1, 1];
    [4, 6, 8, 10].forEach((at, i) => {
      const says = (n: number) => { const copy = Buffer.from(zip); copy.writeUInt16LE(n, end + at); return result(() => readZip(copy, "create")); };
      expect(says(real[i]).error, `${at}`).toBeUndefined();
      expect(says(0xffff).error, `${at}`).toBeUndefined();
      expect(says(2), `${at}`).toMatchObject({ details: { rule: "not_a_zip" } });
    });
    [12, 16].forEach((at) => {
      const copy = Buffer.from(zip);
      copy.writeUInt32LE(1, end + at);
      expect(result(() => readZip(copy, "create")), `${at}`).toMatchObject({ details: { rule: "not_a_zip" } });
    });
  });

  it("checks the checksum of a folder too", () => {
    const zip = (wrongCrc: boolean) => buildZip({ entries: [{ name: "docs/", mode: "40755", wrongCrc }, { name: "docs/a.md", text: "a" }] });
    expect(result(() => readZip(zip(false), "edit")).error).toBeUndefined();
    expect(result(() => readZip(zip(true), "edit"))).toMatchObject({ details: { rule: "broken", path: "docs/" } });
  });

  it("keeps little more of an entry than its record", () => {
    const zip = new ZipWriter();
    for (let i = 0; i < 10_100; i++) zip.file(file(`f${i}`, "x"));
    const pieces = zip.endPieces();
    const kept = [...new Set(pieces.map((p) => p.buffer))].reduce((sum, b) => sum + b.byteLength, 0);
    expect(Buffer.concat(pieces).length).toBeGreaterThan(500_000);
    // Each record in its own small buffer would keep 80 MB
    expect(kept).toBeLessThan(5_000_000);
  });

  it("writes a file that comes in pieces, next to whole ones", async () => {
    const zip = new ZipWriter();
    const pieces = [Buffer.from("a".repeat(100_000)), Buffer.alloc(0), randomBytes(200_000), Buffer.from("end")];
    const parts = [zip.file(file("first", "1"))];
    for (const [path, list] of [["dir/\u00e9.bin", pieces], ["empty", []]] as const) {
      for await (const part of zip.stream(path, Readable.from(list))) parts.push(part);
    }
    parts.push(zip.file(file("last.sh", "2", true)), zip.end());
    const files = Object.fromEntries(openZip(Buffer.concat(parts)).map((e) => [e.shown, e.unpack(1_000_000)!]));
    expect(Object.keys(files)).toEqual(["first", "dir/\u00e9.bin", "empty", "last.sh"]);
    expect(files["dir/\u00e9.bin"].equals(Buffer.concat(pieces))).toBe(true);
    expect([files.empty.length, String(files.first), String(files["last.sh"])]).toEqual([0, "1", "2"]);
    const failing = zip.stream("x", (async function* () { yield Buffer.from("a"); throw new Error("from the source"); })());
    await expect((async () => { for await (const _ of failing); })()).rejects.toThrow("from the source");
  });

  it("uses ZIP64 when a size reads like the mark of the end record", () => {
    const mark = 0x06054b50;
    for (const [at, ends] of [[mark, "the last mark"], [mark + 1, "the only one"]] as const) {
      const zip = new ZipWriter();
      zip.file(file("a.md", "a"));
      // As if 101 MB came before
      (zip as unknown as { at: number }).at = at;
      const bytes = zip.end();
      expect(bytes.lastIndexOf("PK\x05\x06"), ends).toBe(bytes.length - 22);
    }
  });

  it("uses ZIP64 for more entries than a classic zip can count", () => {
    const zip = new ZipWriter();
    const parts = Array.from({ length: 65_536 }, (_, i) => zip.file(file(`f${i}`, "x")));
    const whole = Buffer.concat([...parts, zip.end()]);
    const entries = openZip(whole, Infinity);
    expect(entries).toHaveLength(65_536);
    expect(String(entries[65_535].unpack(10))).toBe("x");
    expect(result(() => openZip(whole))).toMatchObject({ error: "limit_exceeded", details: { limit: "rawZipEntries", actual: 65_536 } });
  }, 60_000);
});

describe("kinds.json", () => {
  it("judges every example", () => {
    for (const c of spec.kinds.examples) expect(kindRule(c.kind, Object.entries(c.files as Record<string, string>).map(([p, t]) => file(p, t))), JSON.stringify(c.files)).toBe(c.rule);
    for (const c of spec.kinds.generated.examples) expect(kindRule("skill", [file("SKILL.md", c.before + c.repeat.repeat(c.times) + c.after)]), String(c.times)).toBe(c.rule);
  });

  it("reads frontmatter in a time that grows with its length only", () => {
    // As many keys as fit, 20 times: about 1 second of processor time. Comparing each key with every other one takes far more than 10.
    // Processor time, because a busy machine only makes the clock on the wall run on.
    const text = `---\n${Array.from({ length: 13_000 }, (_, i) => `${(12_960 + i).toString(36)}:\n`).join("")}---\n`;
    const from = process.cpuUsage();
    const used = () => { const { user, system } = process.cpuUsage(from); return (user + system) / 1e6; };
    for (let i = 0; i < 20 && used() < 10; i++) expect(frontmatter(text)).not.toBeNull();
    expect(used()).toBeLessThan(10);
    expect(frontmatter(`---\n${"[".repeat(60_000)}\n---\n`)).toBeNull();
    expect(frontmatter(`---\n${Array.from({ length: 600_000 }, (_, i) => `k${i}: 1\n`).join("")}---\n`)).toBeNull();
  }, 60_000);

  it("ends the frontmatter at the first line that is exactly ---", () => {
    const skill = (text: string | Uint8Array) => kindRule("skill", [file("SKILL.md", text)]);
    expect(skill("---\n---\nname: a\ndescription: b\n---\n")).toBe("skill_frontmatter_invalid");
    expect(skill("---\nname: a\ndescription: b\n--- \n")).toBe("skill_frontmatter_invalid");
    expect(skill("\ufeff---\nname: a\ndescription: b\n---\n")).toBe("skill_frontmatter_invalid");
    expect(skill("---\nname: a\ndescription: b\n---")).toBeNull();
  });
});

describe("manifest.json", () => {
  it("writes the one stored form", () => {
    const { contents, executable, text } = spec.manifests.canonical;
    const files = Object.entries(contents as Record<string, string>).map(([p, t]) => file(p, t, executable.includes(p)));
    expect(manifestText(manifestOf(files.reverse()))).toBe(text);
    expect(manifestOf(files).files).toEqual(readManifest(text).files);
    expect(manifestText(readManifest(text))).toBe(text);
    expect([...spec.manifests.ordering.input].sort(byBytes)).toEqual(spec.manifests.ordering.sorted);
  });

  it("compares, and refuses what is not a manifest", () => {
    const same = (a: Manifest, b: Manifest) => manifestText(a) === manifestText(b);
    for (const c of spec.manifests.equality) expect(same(c.a, c.b), c.name).toBe(c.equal);
    for (const c of spec.manifests.invalid) expect(() => readManifest(JSON.stringify(c.manifest)), c.name).toThrow("not a manifest");
    for (const text of ["null", "[]", '{"format":1,"files":[null]}', '{"format":1,"files":{}}']) expect(() => readManifest(text), text).toThrow("not a manifest");
    for (const text of ["", "private/plan.md"]) expect(() => readManifest(text), text).toThrow(/^not a manifest$/);
  });
});

it("measures a project path whole, also behind a sign for the home folder", () => {
  const long = `${"a".repeat(200)}/`.repeat(5) + `${"b".repeat(9)}/AGENTS.md`;
  expect(mayInstall("project", "instructions", long)).toBe(true);
  for (const home of ["~/", "%APPDATA%/"]) expect(mayInstall("project", "instructions", home + long), home).toBe(false);
});

it("agrees with the reference on every place that folders and files of the tools can make", () => {
  const parts = ["a", ".a", ".agents", ".claude", ".cursor", "Agents", "commands", "Node_Modules", "rules", "skills", "tidy"];
  const folders = ["", ...parts.flatMap((x) => [x, ...parts.flatMap((y) => [`${x}/${y}`, ...parts.map((z) => `${x}/${y}/${z}`)])])];
  const kinds = [["instructions", ["AGENTS.md", "a.md", "a.mdc"]], ["agent", ["a.md"]], ["skill", ["SKILL.md", "node_modules/a"]]] as const;
  let allowed = 0;
  for (const folder of folders) {
    for (const [kind, files] of kinds) {
      for (const file of files) {
        const path = folder ? `${folder}/${file}` : file;
        const got = mayInstall("project", kind, path, "tidy");
        if (got !== reference.mayInstall("project", kind, path, "tidy")) expect.fail(`${kind} ${path}: ${got}`);
        if (got) allowed++;
      }
    }
  }
  expect(allowed).toBeGreaterThan(300);
  // A skill may hold a skill, and its own packages
  expect(mayInstall("project", "skill", ".claude/skills/tidy/.claude/skills/tidy/SKILL.md", "tidy")).toBe(true);
});

it("allows and refuses the examples of install-paths.json", () => {
  for (const where of ["project", "user"] as const) {
    for (const answer of ["allowed", "refused"] as const) {
      for (const c of spec.installPaths.examples[where][answer]) {
        expect(mayInstall(where === "user" && c.windows ? "user on Windows" : where, c.kind, c.path, c.name), `${c.kind} ${c.path}`).toBe(answer === "allowed");
      }
    }
  }
  for (const c of spec.installPaths.plans) {
    const wrong = new Set(setProblems(c.items.flatMap((i: any) => i.paths)).map((p) => p.path));
    expect(c.items.filter((i: any) => i.paths.some((p: string) => wrong.has(p))).map((i: any) => i.id)).toEqual(c.clash);
  }
});

it("gives up the search for the lines that differ above 2,000 changes", () => {
  const lines = (c: string, count: number) => Array.from({ length: count }, (_, i) => `${c}${i}`);
  expect(steps(lines("a", 1_000), lines("b", 1_000))).toHaveLength(2_000);
  expect(steps(lines("a", 1_000), lines("b", 1_001))).toBeNull();
});

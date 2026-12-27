// @vitest-environment node
import { describe, expect, it } from "vitest";
import { openZip as openOnServer, readZip, writeZip } from "../../packages/core/src";
import { buildZip } from "../../spec/archive-build.mjs";
import archive from "../../spec/archive.json";
import kinds from "../../spec/kinds.json";
import { diff } from "@/lib/diff";
import { readPicked, readUpload } from "@/lib/drop";
import { asSkill, editOf, isTextToMend, join, problemsOf, sortFiles } from "@/lib/files";
import { pieces, visible } from "@/lib/hidden";
import { KINDS, starter, type Kind } from "@/lib/kinds";
import { makeZip, MOST_BYTES, MOST_DEPTH, openZip, room } from "@/lib/zip";
import { file } from "../server/world";

const SKILL = "---\nname: tidy-notes\ndescription: Tidies notes.\n---\nText\n";
const paths = (files: { path: string }[]) => files.map((f) => f.path);
const plain = (files: { path: string; data: Uint8Array; executable: boolean }[]) => files.map((f) => [f.path, Buffer.from(f.data).toString("hex"), f.executable]);

describe("the zip reader of the browser", () => {
  // The browser sends what it has read as a new zip, so it need not know every broken zip.
  // But it never shows other files than the server would have read from the same bytes.
  const small = (archive.cases as any[]).filter((c) => !c.recipe?.entries.some((e: any) => e.repeat));
  const bytesOf = (c: any): Buffer => (c.bytesHex ? Buffer.from(c.bytesHex, "hex") : buildZip(c.recipe));
  it.each(small.map((c) => [c.name, c]))("%s: shows what the server reads, or refuses", async (_, c) => {
    const mine = await openZip(bytesOf(c)).catch((error) => error.code as string);
    if (c.expect.files) expect(typeof mine, mine as string).toBe("object");
    if (typeof mine === "string") return expect(mine).toMatch(/^(archive_refused|limit_exceeded|path_refused)$/);
    let theirs;
    try {
      theirs = openOnServer(bytesOf(c)).filter((e) => !e.shown.endsWith("/")).map((e) => ({ path: e.shown, executable: e.executable, data: e.unpack(5_000_000)! }));
    } catch {
      return;
    }
    expect(plain(mine)).toEqual(plain(theirs));
  });

  it.each(["encrypted", "link", "special_file", "duplicate_entry", "size_mismatch"])("refuses a zip for %s", async (rule) => {
    const cases = small.filter((c) => c.expect.details?.rule === rule);
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) await expect(openZip(bytesOf(c)), c.name).rejects.toMatchObject({ code: expect.stringMatching(/^(archive_refused|limit_exceeded)$/) });
  });

  it("stops at the size that the zip states, and at its own limit", async () => {
    const bomb = buildZip({ entries: [{ name: "a", repeat: { byte: 0, times: 3_000_000 }, method: "deflate", claimSize: 10 }] });
    await expect(openZip(bomb)).rejects.toMatchObject({ code: "archive_refused", details: { rule: "size_mismatch", path: "a" } });
    const large = buildZip({ entries: [{ name: "a", text: "x", claimSize: MOST_BYTES + 1 }] });
    await expect(openZip(large)).rejects.toMatchObject({ code: "limit_exceeded" });
  });

  it("refuses a zip whose last end mark does not close the file, as the server does", async () => {
    const zip = Buffer.from(writeZip([{ path: "a.md", data: Buffer.from("a\n"), executable: false }]));
    const comment = (text: Buffer) => { const out = Buffer.concat([zip, text]); out.writeUInt16LE(text.length, zip.length - 2); return out; };
    expect(plain(await openZip(comment(Buffer.from("made by hand"))))).toEqual([["a.md", "610a", false]]);
    for (const bad of [Buffer.concat([zip, Buffer.from("more")]), comment(Buffer.from("PK\x05\x06")), comment(Buffer.concat([zip, Buffer.from("x")]))]) {
      const refused = { code: "archive_refused", details: { rule: "not_a_zip" } };
      expect(() => openOnServer(bad)).toThrow(expect.objectContaining(refused));
      await expect(openZip(bad)).rejects.toMatchObject(refused);
    }
  });
  it("refuses a file whose bytes are not the ones that went in", async () => {
    const zip = new Uint8Array(await makeZip([file("a.md", "hello")]).arrayBuffer());
    zip[zip.indexOf(0x68, 30)] ^= 1;
    await expect(openZip(zip)).rejects.toMatchObject({ code: "archive_refused", details: { rule: "broken" } });
  });

  it("refuses places and sizes that lead out of the file", async () => {
    const good = new Uint8Array(await makeZip([file("a.md", "hello hello hello")]).arrayBuffer());
    const list = Buffer.from(good).indexOf("PK\x01\x02");
    const broken = async (at: number, value: number, rule: string) => {
      const zip = Buffer.from(good);
      zip.writeUInt16LE(value, at);
      await expect(openZip(zip), `${at}`).rejects.toMatchObject({ code: "archive_refused", details: { rule } });
    };
    await broken(list + 28, 5_000, "not_a_zip");
    await broken(list + 20, 5_000, "broken");
    await broken(list + 42, 5_000, "broken");
    await broken(list + 42, 3, "broken");
    await broken(list + 24, 18, "size_mismatch");
    await broken(good.length - 12, 0xffff, "not_a_zip");
  });

  it("refuses many files that unpack the same bytes, as the server does", async () => {
    const bytes = Uint8Array.from({ length: 5_000 }, (_, i) => (i * i * 31) >> 5);
    const zip = Buffer.from(await makeZip([file("a", bytes)]).arrayBuffer());
    const [list, end] = [zip.indexOf("PK\x01\x02"), zip.length - 22];
    const naming = (count: number) => {
      const entries = Array.from({ length: count }, (_, i) => { const entry = Buffer.from(zip.subarray(list, end)); entry[46] += i; return entry; });
      const last = Buffer.from(zip.subarray(end));
      last.writeUInt16LE(count, 8);
      last.writeUInt16LE(count, 10);
      last.writeUInt32LE(count * (end - list), 12);
      return Buffer.concat([zip.subarray(0, list), ...entries, last]);
    };
    expect(await openZip(naming(1))).toHaveLength(1);
    for (const count of [2, 50]) {
      expect(() => openOnServer(naming(count))).toThrow(expect.objectContaining({ code: "archive_refused" }));
      await expect(openZip(naming(count))).rejects.toMatchObject({ code: "archive_refused", details: { rule: "broken" } });
    }
  });

  it("draws on one budget with the other files of the drop, and stops at deep folders", async () => {
    const zip = async (...files: ReturnType<typeof file>[]) => new Uint8Array(await makeZip(files).arrayBuffer());
    const left = { ...room(), entries: 3 };
    await openZip(await zip(file("a", ""), file("b", "")), left);
    await expect(openZip(await zip(file("a", ""), file("b", "")), left)).rejects.toMatchObject({ code: "limit_exceeded", details: { limit: "entries" } });
    const small = { ...room(), bytes: 10 };
    await openZip(await zip(file("a", "123456")), small);
    await expect(openZip(await zip(file("a", "123456")), small)).rejects.toMatchObject({ code: "limit_exceeded", details: { limit: "bytes" } });
    await expect(openZip(await zip(file(`${"a/".repeat(MOST_DEPTH + 1)}b`, "")))).rejects.toMatchObject({ code: "limit_exceeded", details: { limit: "depth" } });
  });

  it("writes zips that the server takes, with every byte and switch", async () => {
    const files = [file("SKILL.md", SKILL), file("run ✓.sh", "echo", true), file("empty", ""), file("b.bin", new Uint8Array([0, 255, 1]))];
    const zip = new Uint8Array(await makeZip(files).arrayBuffer());
    expect(plain(readZip(zip, "edit")).sort()).toEqual(plain(files).sort());
    expect(plain(await openZip(zip))).toEqual(plain(files));
    expect(plain(await openZip(writeZip(files))).sort()).toEqual(plain(files).sort());
  });
});

describe("a drop", () => {
  it("becomes one folder for each zip, and one zip alone is the drop itself", async () => {
    const zip = async (name: string, ...files: ReturnType<typeof file>[]) => new File([makeZip(files)], name);
    const [one, two] = [await zip("one.zip", file("SKILL.md", "1")), await zip("Two.SKILL", file("SKILL.md", "2"), file("run", "#!/bin/sh", true))];
    expect((await readPicked([one])).files.map((f) => f.path)).toEqual(["SKILL.md"]);
    expect((await readPicked([one, two])).files.map((f) => [f.path, f.executable])).toEqual([["one/SKILL.md", false], ["Two/SKILL.md", false], ["Two/run", true]]);
  });
  it("has the paths of the picked folder, and names once what is not even read", async () => {
    const picked = ["s/SKILL.md", "s/.git/a", "s/.git/b", "s/x/node_modules/c/d", "s/.DS_Store"].map((path) => Object.assign(new File(["x"], path.split("/").pop()!), { webkitRelativePath: path }));
    const { files, skipped } = await readPicked(picked);
    expect([files.map((f) => f.path), skipped]).toEqual([["s/SKILL.md"], ["s/.DS_Store", "s/.git", "s/x/node_modules"]]);
  });
  it("stays as it is when it is for an item that is open, a zip too", async () => {
    const zip = new File([makeZip([file("a", "1")])], "a.zip");
    const { files, skipped } = await readUpload([zip, new File(["#!/bin/sh"], "e\u0301"), new File(["x"], ".DS_Store")]);
    expect([files.map((f) => [f.path, f.executable]), skipped]).toEqual([[["a.zip", false], ["\u00e9", true]], [".DS_Store"]]);
    await expect(readUpload([{ name: "a", size: 60_000_000 }] as unknown as File[])).rejects.toMatchObject({ code: "limit_exceeded" });
  });
});

describe("what a drop holds", () => {
  it("finds every skill of a folder, and keeps nested ones inside", () => {
    const { items, junk, rest } = sortFiles([
      file("skills/a/SKILL.md", SKILL), file("skills/a/x/SKILL.md", SKILL), file("skills/a/.DS_Store", ""), file("skills/b/SKILL.md", SKILL.replace("tidy-notes", "b")), file("skills/README.txt", "hi"),
    ]);
    expect(items.map((i) => [i.kind, i.name, i.description, paths(i.files)])).toEqual([
      ["skill", "tidy-notes", "Tidies notes.", ["SKILL.md", "x/SKILL.md"]], ["skill", "b", "Tidies notes.", ["SKILL.md"]],
    ]);
    expect([junk, rest]).toEqual([["skills/a/.DS_Store"], ["skills/README.txt"]]);
  });

  it("does not take the folder abc for a part of the skill in ab", () => {
    const { items } = sortFiles([file("ab/SKILL.md", SKILL), file("abc/SKILL.md", SKILL), file("abc/a", "")]);
    expect(items.map((i) => paths(i.files))).toEqual([["SKILL.md"], ["SKILL.md", "a"]]);
  });

  it("knows the files of a repository by their places", () => {
    const { items, rest } = sortFiles([
      file("repo/AGENTS.md", "a"), file("repo/packages/web/AGENTS.md", "b"), file("repo/.claude/agents/r.md", "c"), file("repo/.mcp.json", "{}"), file("repo/src/index.ts", ""),
      file("repo/.claude/skills/s/SKILL.md", SKILL),
    ]);
    expect(items.map((i) => [i.kind, i.files[0].path, i.repositoryPath]).sort()).toEqual([
      ["agent", "r.md", ".claude/agents"], ["instructions", "AGENTS.md", undefined], ["instructions", "AGENTS.md", "packages/web"], ["mcp", ".mcp.json", undefined], ["skill", "SKILL.md", undefined],
    ]);
    expect(rest).toEqual(["repo/src/index.ts"]);
    expect(sortFiles([file(".claude/agents/r.md", "c"), file(".claude/commands/go.md", "d")]).items).toMatchObject([
      { kind: "agent", repositoryPath: ".claude/agents" }, { kind: "instructions", repositoryPath: ".claude/commands" },
    ]);
  });

  it.each([
    ["notes.md", "just text", "instructions"], ["helper.md", "---\nname: a\ndescription: b\n---\n", "agent"], ["x.json", '{"mcpServers":{}}', "mcp"], ["SKILL.md", SKILL, "skill"],
  ])("guesses the kind of %s alone", (path, text, kind) => {
    expect(sortFiles([file(path, text)]).items).toMatchObject([{ kind, files: [{ path }] }]);
    expect(sortFiles([file(`folder/${path}`, text)]).items[0].kind).toBe(kind);
  });

  it("takes a file that was chosen itself in the same way alone and next to others", async () => {
    const [agent, mcp, notes] = [["reviewer.md", "---\nname: a\ndescription: b\n---\n"], [".mcp.json", '{"mcpServers":{}}'], ["ide\u0301.md", "text"]].map(([name, text]) => new File([text], name));
    const kindsOf = async (...list: File[]) => { const { files, chosen } = await readPicked(list); const { items, rest } = sortFiles(files, chosen); expect(rest).toEqual([]); return items.map((i) => `${i.name} ${i.kind}`).sort(); };
    const alone = [...await kindsOf(agent), ...await kindsOf(mcp), ...await kindsOf(notes)].sort();
    expect(alone).toEqual([".mcp.json mcp", "id\u00e9.md instructions", "reviewer.md agent"]);
    expect(await kindsOf(agent, mcp, notes)).toEqual(alone);
    // What a zip or a folder brought along was not chosen
    const { files, chosen } = await readPicked([new File([makeZip([file("AGENTS.md", "a"), file("LICENSE", "b")])], "repo.zip")]);
    expect(sortFiles(files, chosen)).toMatchObject({ items: [{ name: "AGENTS.md" }], rest: ["LICENSE"] });
  });

  it("does not let a picture that was chosen stop the files next to it", async () => {
    const list = [["AGENTS.md", "a"], ["LICENSE", "b"], ["logo.png", "\x89PNG\0"]].map(([name, text]) => new File([text], name));
    const { files, chosen } = await readPicked(list);
    const { items, rest } = sortFiles(files, chosen);
    expect([items.map((i) => i.name), rest]).toEqual([["AGENTS.md", "LICENSE"], ["logo.png"]]);
    expect(items.flatMap((i) => problemsOf(i.kind, i.files))).toEqual([]);
  });

  it("sorts as many skills as a drop can hold without delay", () => {
    const files = Array.from({ length: 5_000 }, (_, i) => file(`s${i}/SKILL.md`, ""));
    const start = performance.now();
    expect(sortFiles(files).items).toHaveLength(5_000);
    // 0.03 s on a quiet computer, and 1 s when each skill looks at every file
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("joins the Unicode forms of macOS", () => {
    expect(sortFiles([file("s/SKILL.md", SKILL), file("s/e\u0301.md", "")]).items[0].files[1].path).toBe("\u00e9.md");
  });
});

describe("problems before an upload", () => {
  it.each(KINDS)("finds none in the starter for %s", (kind) => expect(problemsOf(kind, starter(kind))).toEqual([]));
  it("says how much is too much, to the byte", () => {
    const most = 5_000_000;
    const skill = (bytes: number) => [file("SKILL.md", SKILL), file("a.bin", new Uint8Array(bytes - SKILL.length))];
    expect(problemsOf("skill", skill(most))).toEqual([]);
    expect(problemsOf("skill", skill(most + 1)).map((p) => p.text)).toEqual(["The files are 5,000,001 bytes in total. An item can have at most 5,000,000 bytes. Remove at least 1 byte."]);
  });
  it("takes 100 files and not one more", () => {
    const skill = (n: number) => [file("SKILL.md", SKILL), ...Array.from({ length: n - 1 }, (_, i) => file(`${i}.md`, ""))];
    expect(problemsOf("skill", skill(100))).toEqual([]);
    expect(problemsOf("skill", skill(101)).map((p) => p.text)).toEqual(["There are 101 files. An item can have at most 100."]);
  });
  it.each([
    ["name: smörgåsbord-översättare\ndescription: d", ["The name in SKILL.md cannot have ö, å, ä. It can have small letters from a to z, digits and single hyphens."]],
    ["name: Tidy Notes\ndescription: d", ["The name in SKILL.md cannot have T, a space, N. It can have small letters from a to z, digits and single hyphens."]],
    ["name: a\u0308\ndescription: d", ["The name in SKILL.md cannot have ä. It can have small letters from a to z, digits and single hyphens."]],
    ["name: \"a\\u200bb\"\ndescription: d", ["The name in SKILL.md cannot have [U+200B]. It can have small letters from a to z, digits and single hyphens."]],
    ["name: tidy--notes\ndescription: d", ["The name in SKILL.md can have a single hyphen between letters or digits, and none at its start or end."]],
    [`name: ${"a".repeat(65)}\ndescription: d`, ["The name in SKILL.md has 65 characters. It can have at most 64."]],
    ["name: 2026\ndescription: d", ["The name in SKILL.md is not text. Put it between quotes."]],
    ["title: a", ["The block at the start of SKILL.md has no name.", "The block at the start of SKILL.md has no description."]],
    [`name: a\ndescription: ${"d".repeat(1025)}`, ["The description in SKILL.md has 1,025 characters. It can have at most 1,024."]],
  ])("names what is wrong in the block of a skill: %.40s", (head, texts) => {
    expect(problemsOf("skill", [file("SKILL.md", `---\n${head}\n---\n`)]).map((p) => p.text)).toEqual(texts);
  });
  const UNREADABLE = "The block between the two lines of --- in SKILL.md cannot be read. A text with a colon and a space in it needs quotes around it, a quote that opens has to close, and no name can stand there twice.";
  const EMPTY = ["The block at the start of SKILL.md has no name.", "The block at the start of SKILL.md has no description."];
  it.each([
    ["no block", "# Tidy\n", ["SKILL.md has to start with a block between two lines of ---, with a name and a description."]],
    ["no end", "---\nname: a\ndescription: d\n\nText\n", ["The block at the start of SKILL.md has no end. Put a line with only --- after the description."]],
    ["a colon in a text", "---\r\nname: a\r\ndescription: Use when: the build fails.\r\n---\r\n", [UNREADABLE]],
    ["a name twice", "---\nname: a\nname: b\ndescription: d\n---\n", [UNREADABLE]],
    ["an open quote", "---\nname: a\ndescription: \"d\n---\n", [UNREADABLE]],
    ["nothing in it", "---\n---\n", EMPTY],
    ["no fields in it", "---\nTidies notes\n---\n", EMPTY],
  ])("tells apart how the block of a skill is broken: %s", (_, text, texts) => {
    expect(problemsOf("skill", [file("SKILL.md", text)]).map((p) => p.text)).toEqual(texts);
  });
  it("has a reason for every skill that the server refuses, and none for the others", () => {
    for (const { kind, files, rule } of kinds.examples as { kind: Kind; files: Record<string, string>; rule: string | null }[]) {
      const problems = problemsOf(kind, Object.entries(files).map(([path, text]) => file(path, text)));
      expect(problems.length > 0, JSON.stringify(files)).toBe(rule !== null);
    }
  });
  it("names the file and what to do", () => {
    const problems = problemsOf("skill", [file("skill.md", SKILL), file("a?.md", ""), file("A.md", ""), file("a.md", "")]);
    expect(problems.map((p) => p.path)).toEqual(["a?.md", "A.md", "a.md", undefined]);
    expect(problems.at(-1)!.text).toContain("SKILL.md");
  });
});

describe("a text that an editor saved in another form", () => {
  const [MCP, BOM] = ['{"mcpServers":{}}', (name: string) => `${name} starts with a byte order mark (BOM), which nobody sees. Save it as UTF-8 without BOM, then add it again.`];
  const wide = (text: string) => new Uint8Array(Buffer.from(`\ufeff${text}`, "utf16le"));
  const said = (kind: Kind, path: string, data: string | Uint8Array) => problemsOf(kind, [file(path, data)]).map((p) => p.text);
  it("is named when the byte order mark is what stops it, with what else is wrong", () => {
    expect(said("skill", "SKILL.md", `\ufeff${SKILL}`)).toEqual([BOM("SKILL.md")]);
    expect(said("skill", "SKILL.md", "\ufeff---\nname: a\n---\n")).toEqual([BOM("SKILL.md"), "The block at the start of SKILL.md has no description."]);
    expect(said("mcp", "mcp.json", `\ufeff${MCP}`)).toEqual([BOM("mcp.json")]);
    // Once, however many there are
    expect(said("skill", "SKILL.md", `${"\ufeff".repeat(20_000)}${SKILL}`)).toEqual([BOM("SKILL.md")]);
    expect(said("instructions", "AGENTS.md", "\ufeff# Rules\n")).toEqual([]);
    // Nobody can see the mark in a field either
    expect([`\ufeff${SKILL}`, "# No block\n"].map((text) => isTextToMend("skill", [file("SKILL.md", text)]))).toEqual([false, true]);
  });
  it("is named when it is UTF-16, or no UTF-8 at all", () => {
    for (const [kind, path, text] of [["skill", "SKILL.md", SKILL], ["instructions", "AGENTS.md", "# Rules\n"], ["mcp", "mcp.json", MCP]] as const) {
      expect(said(kind, path, wide(text))).toEqual([`${path} is saved as UTF-16. Save it as UTF-8, then add it again.`]);
    }
    expect(said("skill", "SKILL.md", new Uint8Array(Buffer.from(SKILL.replace("Text", "caf\u00e9"), "latin1")))).toEqual(["SKILL.md is not UTF-8 text. Save it as UTF-8, then add it again."]);
  });
});

describe("edits", () => {
  const base = [file("a", "1"), file("b", "1"), file("c", "1")];
  it("sends only what changed, a switch included", () => {
    const { changed, deleted } = editOf(base, [file("a", "1"), file("b", "1", true), file("d", "new")]);
    expect([paths(changed), deleted]).toEqual([["b", "d"], ["c"]]);
    expect(editOf(base, [...base])).toEqual({ changed: [], deleted: [] });
  });

  it("joins two edits, and asks only where both changed one file", () => {
    const mine = [file("a", "mine"), file("b", "1"), file("c", "mine"), file("new", "same")];
    const theirs = [file("a", "1"), file("b", "theirs"), file("c", "theirs"), file("new", "same")];
    const { files, clashes, onlyMine, onlyTheirs } = join("skill", base, mine, theirs);
    expect(files.map((f) => [f.path, Buffer.from(f.data).toString()])).toEqual([["a", "mine"], ["b", "theirs"], ["new", "same"]]);
    expect(paths(clashes)).toEqual(["c"]);
    expect([onlyMine, onlyTheirs]).toEqual([["a"], ["b"]]);
  });

  it("asks when one side deleted what the other one changed, and keeps other deletions", () => {
    const { files, clashes } = join("skill", base, [file("b", "1"), file("c", "1")], [file("a", "theirs"), file("b", "1")]);
    expect(clashes).toMatchObject([{ path: "a", mine: undefined, theirs: { path: "a" } }]);
    expect(paths(files)).toEqual(["b"]);
  });

  it("takes a kind with one file as one choice", () => {
    const [old, mine, theirs] = [[file("a.md", "1")], [file("a.md", "mine")], [file("b.md", "theirs")]];
    expect(join("agent", old, old, theirs).files).toEqual(theirs);
    expect(join("agent", old, mine, old).files).toEqual(mine);
    expect(join("agent", old, mine, theirs)).toMatchObject({ files: [], clashes: [{ path: "b.md", mine: { path: "a.md" }, theirs: { path: "b.md" } }] });
  });

  it("keeps what both sides deleted out, and what one side deleted", () => {
    expect(join("skill", base, [file("b", "1")], [file("b", "1")]).files.map((f) => f.path)).toEqual(["b"]);
    expect(join("skill", base, [file("b", "1"), file("c", "1")], base).files.map((f) => f.path)).toEqual(["b", "c"]);
  });

  it("asks about every difference when nobody has the base any more", () => {
    const { files, clashes, onlyMine, onlyTheirs } = join("skill", null, [file("a", "1"), file("b", "mine")], [file("a", "1"), file("b", "theirs"), file("c", "new")]);
    expect([paths(files), paths(clashes), onlyMine, onlyTheirs]).toEqual([["a"], ["b", "c"], [], []]);
  });

  it("takes the file of a kind with one file as one choice, its name included", () => {
    const [old, mine, theirs] = [[file("a.md", "1")], [file("b.md", "1")], [file("a.md", "2")]];
    expect(join("instructions", old, mine, theirs)).toEqual({ files: [], clashes: [{ path: "a.md", mine: mine[0], theirs: theirs[0] }], onlyMine: [], onlyTheirs: [] });
    expect(join("instructions", old, mine, old).files).toEqual(mine);
    expect(join("instructions", old, old, theirs).files).toEqual(theirs);
  });
});

describe("a command as a skill", () => {
  it("has one kind of line end, whatever the command had", () => {
    const text = Buffer.from(asSkill("go.md", "one\r\ntwo\rthree\n")[0].data).toString();
    expect(text).not.toContain("\r");
    expect(text).toMatch(/one\ntwo\nthree\n$/);
  });
});

describe("the comparison of lines", () => {
  const shown = (a: string, b: string) => diff(a, b).hunks.map((h) => h.map((l) => ({ same: " ", add: "+", del: "-" })[l.type] + l.text).join("\n"));
  it("shows a change with three lines around it, and far changes apart", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `${i}`);
    const next = lines.map((l) => (l === "5" ? "five" : l === "25" ? "more" : l));
    expect(shown(lines.join("\n"), next.join("\n"))).toEqual([" 2\n 3\n 4\n-5\n+five\n 6\n 7\n 8", " 22\n 23\n 24\n-25\n+more\n 26\n 27\n 28"]);
  });

  it("shows no line for a change that only the line ends have, and tells it", () => {
    expect(diff("a\r\nb\r\n", "a\nb\n")).toMatchObject({ hunks: [], ends: 2, open: null });
    expect(diff("a\n", "a")).toMatchObject({ hunks: [], ends: 0, open: "new" });
    expect(diff("a", "a\n")).toMatchObject({ hunks: [], open: "old" });
    expect(diff("a\n", "a\n")).toMatchObject({ hunks: [], ends: 0, open: null });
    expect(shown("a\r\n", "a\rb\r\n")).toEqual(["-a\n+a\rb"]);
  });

  it("rebuilds both texts from its lines, whatever they are", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      const [a, b] = [0, 1].map(() => Array.from({ length: random(12) }, () => "abc"[random(3)]));
      const { hunks, added, removed } = diff(a.join("\n"), b.join("\n"));
      expect(a.length - removed + added).toBe(b.length);
      // Walks along both sides, and the lines between two hunks are the same
      let [i, j] = [0, 0];
      for (const line of hunks.flat()) {
        while (i < (line.old ?? a.length + 1) - 1 && line.type !== "add") { expect(a[i++]).toBe(b[j++]); }
        while (line.type === "add" && j < line.new! - 1) { expect(a[i++]).toBe(b[j++]); }
        if (line.type !== "add") expect(a[i++]).toBe(line.text);
        if (line.type !== "del") expect(b[j++]).toBe(line.text);
      }
      expect(a.slice(i)).toEqual(b.slice(j));
    }
  });

  it("shows everything as changed when too many lines differ, and stays fast", () => {
    const [a, b] = ["a", "b"].map((c) => Array.from({ length: 20_000 }, (_, i) => `${c}${i}`).join("\n"));
    const start = Date.now();
    expect(diff(a, b)).toMatchObject({ added: 20_000, removed: 20_000 });
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});

describe("hidden characters", () => {
  it("cuts them out as pieces with their code", () => {
    expect(pieces("a\u202eb\u200b")).toEqual([{ text: "a" }, { hidden: "U+202E" }, { text: "b" }, { hidden: "U+200B" }]);
    expect(visible("x\u{e0041}")).toBe("x[U+E0041]");
    expect(visible("a\u3164b\u{e0100}\ufe00 c\rd\r\n")).toBe("a[U+3164]b[U+E0100][U+FE00] c[U+D]d\r\n".replace("U+D]", "U+000D]"));
    expect(pieces("שלום 👩‍💻\n\t")).toEqual([{ text: "שלום 👩‍💻\n\t" }]);
  });
});

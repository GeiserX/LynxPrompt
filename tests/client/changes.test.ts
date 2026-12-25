// @vitest-environment node
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import YAML from "yaml";
import { writeZip, type FileContent } from "../../packages/core/src";
import { diff, Problem, pull, push, Settings, status, type Context } from "../../packages/client/src";
import { oldChecksum } from "../../packages/client/src/old";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "../server/databases";
import { call, endWorld, file, person, token, world, type As, type Person } from "../server/world";
import { get, Machine, put, serve, tree, type Served } from "./serve";

// What pull and push do to the files that lie here: nothing goes that the
// person was not shown, and a command that stopped can be run again.

const windows = process.platform === "win32";
const head = (name: string, more = "") => `---\nname: ${name}\ndescription: Does a thing.\n---\nSteps.\n${more}`;
const [A, B] = [".agents/skills/tidy", ".claude/skills/tidy"];

describe.skipIf(!base)("changes to files", () => {
  let rt: Runtime, server: Served, me: Person, mine: As, m: Machine, folder: string;
  let answers: (boolean | (() => void))[], asked: string[], told: string[];

  const context = (on = m): Context => ({
    settings: new Settings({ ...on.env, LYNXPROMPT_TOKEN: mine.bearer }), userAgent: "test",
    ui: {
      ask: async (question, about) => {
        asked.push([...about, question].join("\n"));
        const next = answers.shift();
        if (typeof next === "function") next();
        return next === undefined ? null : next !== false;
      },
      tell: (text) => { told.push(text); },
    },
  });
  const here = () => ({ cwd: folder });
  const refusal = (work: Promise<unknown>): Promise<Problem> => work.then(() => { throw new Error("It was not refused"); }, (error) => { if (error instanceof Problem) return error; throw error; });
  const file_ = () => get(folder, ".lynxprompt/items.json");
  const tracked = () => JSON.parse(file_()).items;
  const skill = (...more: FileContent[]) => [file("SKILL.md", head("tidy")), ...more];
  const make = async (files: FileContent[], kind = "skill", more = {}): Promise<string> => {
    const { status: code, body } = await call(me.session, "POST", "/items", { meta: { collectionId: me.personal, kind, ...more }, archive: writeZip(files) });
    if (code !== 201) throw new Error(JSON.stringify(body));
    return body.id;
  };
  const save = async (id: string, baseVersion: number, files: FileContent[], deleted: string[] = []) => {
    const { status: code, body } = await call(me.session, "POST", `/items/${id}/versions`, { meta: { baseVersion, baseCollectionId: me.personal, deleted }, ...(files.length && { archive: writeZip(files) }) });
    if (code !== 201) throw new Error(JSON.stringify(body));
  };
  const current = async (id: string) => (await call(me.session, "GET", `/items/${id}`)).body;
  const paths = async (id: string) => (await current(id)).manifest.files.map((f: { path: string }) => f.path);
  const tree_ = (at: string, files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([path, text]) => [`${at}/${path}`, text]));
  /** One skill of the person, here at both places. */
  const both = async (...more: FileContent[]) => {
    const id = await make(skill(...more));
    await pull(context(), { ...here(), what: [id], to: [A, B] });
    return id;
  };
  /** The same project on a machine that has agreed to nothing. */
  const clone = () => {
    const next = new Machine(server.url);
    const there = next.project("clone");
    put(there, tree(folder));
    machines.push(next);
    return { next, there };
  };
  const machines: Machine[] = [];

  beforeAll(async () => {
    rt = await world("changes");
    server = await serve();
    me = await person(rt);
    mine = await token(rt, me.id, "write");
  }, 120_000);
  afterAll(async () => {
    await server?.close();
    await endWorld(rt);
    await dropDatabases();
  });
  beforeEach(async () => {
    [answers, asked, told] = [[], [], []];
    await rt.db.item.deleteMany();
    m = new Machine(server.url);
    machines.push(m);
    folder = m.project("p");
  });
  afterEach(() => {
    server.before = server.after = null;
    machines.splice(0).forEach((x) => x.remove());
  });

  describe("the other copies in a push", () => {
    it("lose no file that the link does not know", async () => {
      const id = await both();
      put(folder, { [`${A}/notes`]: "from A", [`${B}/notes`]: "only B" });
      const refused = await refusal(push(context(), { ...here(), what: [A] }));
      expect([refused.code, refused.line.includes(`${B}/notes`)]).toEqual(["needs_answer", true]);
      expect([get(folder, `${B}/notes`), (await current(id)).version]).toEqual(["only B", 1]);
      answers = [true];
      await push(context(), { ...here(), what: [A] });
      expect([get(folder, `${B}/notes`), (await current(id)).version]).toEqual(["from A", 2]);
    });

    it("say with --yes what they lost", async () => {
      await both();
      put(folder, { [`${A}/notes`]: "from A", [`${B}/notes`]: "only B" });
      await push(context(), { ...here(), what: [A], yes: true });
      expect(told.join("\n")).toContain(`${B}/notes`);
    });

    it("keep a file that was changed there and is gone from the pushed one", async () => {
      const id = await both(file("notes", "1"));
      fs.rmSync(join(folder, A, "notes"));
      put(folder, { [`${B}/notes`]: "unsaved" });
      const refused = await refusal(push(context(), { ...here(), what: [A], yes: true }));
      expect([refused.code, refused.line.includes(`${B}/notes`)]).toEqual(["conflict", true]);
      expect([get(folder, `${B}/notes`), (await current(id)).version]).toEqual(["unsaved", 1]);
      // Without a change there, it goes with a yes that names it
      put(folder, { [`${B}/notes`]: "1" });
      answers = [true];
      await push(context(), { ...here(), what: [A] });
      expect(asked.at(-1)).toContain(`${B}/notes`);
      expect(fs.existsSync(join(folder, B, "notes"))).toBe(false);
    });

    it("need a yes of this machine, each one", async () => {
      const id = await both();
      const { next, there } = clone();
      put(there, { [`${A}/SKILL.md`]: head("tidy", "Two\n") });
      const refused = await refusal(push(context(next), { cwd: there, what: [A], item: id }));
      expect([refused.code, refused.line.includes(B)]).toEqual(["needs_answer", true]);
      expect((await current(id)).version).toBe(1);
      // The way that the message names
      await pull(context(next), { cwd: there, what: [id], to: [B] });
      await push(context(next), { cwd: there, what: [A], item: id });
      expect(get(there, `${B}/SKILL.md`)).toBe(head("tidy", "Two\n"));
    });

    it("are finished by the same command after the disk was full", async () => {
      const id = await both();
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "Two\n") });
      const blocker = join(folder, B, "SKILL.md");
      // The server saves, and then the copy here is another one than the plan saw
      server.after = (request) => { if (request.method === "POST") put(folder, { [`${B}/SKILL.md`]: "meanwhile" }); return false; };
      const first = await refusal(push(context(), { ...here(), what: [A] }));
      expect(first.line).toContain("is saved as version 2");
      expect(first.details.saved).toMatchObject({ id, version: 2 });
      server.after = null;
      fs.writeFileSync(blocker, head("tidy"));
      expect((await push(context(), { ...here(), what: [A] })).pushed[0]).toMatchObject({ version: 2, sent: [] });
      expect([get(folder, `${B}/SKILL.md`), tracked()[0].version, (await current(id)).version]).toEqual([head("tidy", "Two\n"), 2, 2]);
      expect((await status(context(), here())).clean).toBe(true);
    });

    it("stop it before the save when something of the person is in the way", async () => {
      const id = await both();
      put(folder, { [`${A}/notes`]: "a file", [`${B}/notes/own`]: "own" });
      const refused = await refusal(push(context(), { ...here(), what: [A], yes: true }));
      expect([refused.code, refused.line.includes(`${B}/notes/own`), (await current(id)).version]).toEqual(["conflict", true, 1]);
    });

    it("and the server hold what the link says, or nothing is saved", async () => {
      const id = await both();
      const other = head("tidy", "Another\n");
      // The link names version 1, and other files than the ones that version 1 has
      const [entry] = tracked();
      const file_1 = { ...entry.files[0], size: other.length, sha256: createHash("sha256").update(other).digest("hex") };
      put(folder, { ".lynxprompt/items.json": JSON.stringify({ format: 2, server: server.url, items: [{ ...entry, files: [file_1] }] }), [`${A}/SKILL.md`]: head("tidy", "Mine\n"), [`${B}/SKILL.md`]: other });
      const refused = await refusal(push(context(), { ...here(), what: [A], yes: true }));
      expect([refused.code, refused.line.includes("--keep"), (await current(id)).version]).toEqual(["conflict", true, 1]);
    });

    it("are not finished over a change", async () => {
      const id = await both();
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "Two\n"), [`${B}/SKILL.md`]: "mine" });
      await save(id, 1, skill().map((f) => ({ ...f, data: Buffer.from(head("tidy", "Two\n")) })));
      expect((await refusal(push(context(), { ...here(), what: [A] }))).line).toContain(`${B}/SKILL.md`);
      expect(get(folder, `${B}/SKILL.md`)).toBe("mine");
    });
  });

  describe("values that were filled in", () => {
    it("stay here while one copy may still hold them", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" } });
      await pull(context(), { ...here(), what: [id], to: [A], values: { UNUSED: "x" }, replace: true });
      expect(get(folder, `${B}/SKILL.md`)).toContain("LocalValue");
      expect((await refusal(push(context(), { ...here(), what: [B], yes: true }))).code).toBe("filled");
      expect((await current(id)).version).toBe(1);
      // Every copy without them: then the item is like any other
      await pull(context(), { ...here(), what: [id], values: { UNUSED: "x" }, replace: true });
      expect(tracked()[0]).not.toHaveProperty("filled");
      put(folder, { [`${B}/SKILL.md`]: head("tidy", "New\n") });
      await push(context(), { ...here(), what: [B] });
      expect((await current(id)).version).toBe(2);
    });

    it("stay here when the folder moved and is linked by hand", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      fs.mkdirSync(join(folder, ".claude/skills"), { recursive: true });
      fs.renameSync(join(folder, A), join(folder, B));
      expect((await refusal(push(context(), { ...here(), what: [B], item: id, yes: true }))).code).toBe("filled");
      expect((await current(id)).version).toBe(1);
    });

    it("stay here when version 4 filled them in", async () => {
      const id = await make([file("AGENTS.md", "Use [[NAME]]\n")], "instructions", { repositoryPath: "" });
      put(folder, { "AGENTS.md": "Use LocalValue\n", ".lynxprompt/blueprints.yml": YAML.stringify({ version: "1", blueprints: [{ id: `bp_${id}`, file: "AGENTS.md", checksum: oldChecksum("Use [[NAME]]\n"), localChecksum: oldChecksum("Use LocalValue\n"), variables: { NAME: "LocalValue" } }] }) });
      answers = [true];
      expect((await refusal(push(context(), { ...here(), what: ["AGENTS.md"], item: id }))).code).toBe("filled");
      await rt.db.item.deleteMany();
      expect((await refusal(push(context(), { ...here(), what: ["AGENTS.md"], yes: true }))).code).toBe("filled");
      expect(await rt.db.item.count()).toBe(0);
    });
  });

  describe("a pull", () => {
    it("never deletes a file that was changed here, whatever the options say", async () => {
      const id = await make(skill(file("notes", "1")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      put(folder, { [`${A}/notes`]: "unsaved" });
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))], ["notes"]);
      const before = tree(folder);
      for (const more of [{}, { replace: true }, { replace: true, yes: true }, { what: [A], replace: true, yes: true }]) {
        answers = [true, true];
        const refused = await refusal(pull(context(), { ...here(), ...more }));
        expect([refused.code, refused.line.includes(`${A}/notes`), refused.line.includes("--keep")], JSON.stringify(more)).toEqual(["conflict", true, true]);
        expect(tree(folder)).toEqual(before);
      }
      fs.rmSync(join(folder, A, "notes"));
      expect((await pull(context(), here()))[0]).toMatchObject({ result: "updated", version: 2 });
    });

    it("writes only to the places that this machine agreed to", async () => {
      const id = await both();
      const { next, there } = clone();
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))]);
      const before = tree(there);
      const refused = await refusal(pull(context(next), { cwd: there, what: [id], to: [A] }));
      expect([refused.code, refused.line.includes(`--to ${A} --to ${B}`)]).toEqual(["needs_answer", true]);
      expect(tree(there)).toEqual(before);
      await pull(context(next), { cwd: there, what: [id], to: [A, B] });
      expect(get(there, `${B}/SKILL.md`)).toBe(head("tidy", "Two\n"));
    });

    it.skipIf(windows)("sees an execute bit that was set while it asked", async () => {
      const id = await make(skill(file("old", "1")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))], ["old"]);
      answers = [() => fs.chmodSync(join(folder, A, "SKILL.md"), 0o755)];
      expect((await refusal(pull(context(), here()))).code).toBe("changed_meanwhile");
      expect(fs.statSync(join(folder, A, "SKILL.md")).mode & 0o111).not.toBe(0);
    });

    it("goes back to an older version only when the person says how", async () => {
      const id = await both();
      put(folder, { ".lynxprompt/items.json": file_().replace('"version": 1', '"version": 10') });
      expect((await status(context(), here())).items[0]).toMatchObject({ server: "older", clean: false, version: 10, currentVersion: 1 });
      for (const what of [[], [A], [id]]) expect((await refusal(pull(context(), { ...here(), what }))).code).toBe("conflict");
      expect((await refusal(pull(context(), { ...here(), what: [id], to: [A] }))).code).toBe("conflict");
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "Mine\n") });
      expect((await refusal(push(context(), { ...here(), what: [A], yes: true }))).line).toContain("--keep");
      expect(tracked()[0].version).toBe(10);
      await pull(context(), { ...here(), what: [A], keep: true });
      expect((await push(context(), { ...here(), what: [A] })).pushed[0].version).toBe(2);
    });

    it("moves the link of a skill that got another name, and leaves the old files", async () => {
      const id = await make(skill());
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("SKILL.md", head("tidy2"))]);
      const next = ".agents/skills/tidy2";
      expect((await refusal(pull(context(), here()))).line).toContain(`lynxp pull ${id} --to ${next}`);
      expect((await refusal(pull(context(), { ...here(), what: [id], to: [next] }))).code).toBe("needs_answer");
      answers = [true];
      await pull(context(), { ...here(), what: [id], to: [next] });
      expect(asked.at(-1)).toMatch(new RegExp(`${A}[\\s\\S]*stay`));
      expect(tracked()[0]).toMatchObject({ version: 2, targets: [next] });
      expect([get(folder, `${A}/SKILL.md`), get(folder, `${next}/SKILL.md`)]).toEqual([head("tidy"), head("tidy2")]);
    });

    it("follows a file that became a folder, and one that became a file again", async () => {
      const id = await make(skill(file("notes", "1")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("notes/a", "a"), file("notes/b/c", "c")], ["notes"]);
      expect((await diff(context(), here()))[0].files.map((f) => [f.path, f.state])).toEqual([["notes/a", "only on the server"], ["notes/b/c", "only on the server"], ["notes", "only here"]]);
      // A file of the person in the way stops it
      put(folder, { [`${A}/notes`]: "mine" });
      expect((await refusal(pull(context(), { ...here(), yes: true, replace: true }))).code).toBe("conflict");
      put(folder, { [`${A}/notes`]: "1" });
      await pull(context(), { ...here(), yes: true });
      expect(tree(join(folder, A))).toEqual({ "SKILL.md": head("tidy"), "notes/a": "a", "notes/b/c": "c" });

      await save(id, 2, [file("notes", "2")], ["notes/a", "notes/b/c"]);
      put(folder, { [`${A}/notes/own`]: "own" });
      expect((await refusal(pull(context(), { ...here(), yes: true, replace: true }))).line).toContain("notes/own");
      expect(get(folder, `${A}/notes/a`)).toBe("a");
      fs.rmSync(join(folder, A, "notes/own"));
      // As after a stop in the middle
      fs.rmSync(join(folder, A, "notes/a"));
      await pull(context(), { ...here(), yes: true });
      expect(tree(join(folder, A))).toEqual({ "SKILL.md": head("tidy"), notes: "2" });
      expect((await status(context(), here())).clean).toBe(true);
    });
  });

  describe("a name that differs only in capitals", () => {
    const names = (at = A) => fs.readdirSync(join(folder, at), { recursive: true }).map((p) => String(p).replaceAll("\\", "/")).sort();
    it("follows a rename on the server", async () => {
      const id = await make(skill(file("log.txt", "1"), file("Docs/a", "a"), file("Docs/b", "b")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("Log.txt", "1"), file("docs/a", "a2"), file("docs/b", "b")], ["log.txt", "Docs/a", "Docs/b"]);
      await pull(context(), here());
      expect(asked).toEqual([]);
      expect(names()).toEqual(["Log.txt", "SKILL.md", "docs", "docs/a", "docs/b"]);
      expect(get(folder, `${A}/docs/a`)).toBe("a2");
      expect((await status(context(), here())).clean).toBe(true);
    });
    it("does not replace a changed file on the way", async () => {
      const id = await make(skill(file("log.txt", "1")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("Log.txt", "2")], ["log.txt"]);
      put(folder, { [`${A}/log.txt`]: "mine" });
      expect((await refusal(pull(context(), here()))).code).toBe("conflict");
      expect([names(), get(folder, `${A}/log.txt`)]).toEqual([["SKILL.md", "log.txt"], "mine"]);
    });
    it("is sent as a rename, to the other copy too", async () => {
      const id = await both(file("log.txt", "1"));
      fs.renameSync(join(folder, A, "log.txt"), join(folder, A, "Log.txt"));
      await push(context(), { ...here(), what: [A] });
      expect(asked).toEqual([]);
      expect(await paths(id)).toEqual(["Log.txt", "SKILL.md"]);
      expect([names(A), names(B)]).toEqual([["Log.txt", "SKILL.md"], ["Log.txt", "SKILL.md"]]);
      expect((await status(context(), here())).clean).toBe(true);
    });
    it("of a single file on the server leaves the file here", async () => {
      const id = await make([file("notes.md", "1")], "instructions", { repositoryPath: ".claude/rules" });
      await pull(context(), { ...here(), what: [id] });
      await save(id, 1, [file("other.md", "1")], ["notes.md"]);
      await pull(context(), { ...here(), yes: true });
      expect(get(folder, ".claude/rules/notes.md")).toBe("1");
      expect((await diff(context(), here()))).toEqual([]);
    });
  });

  describe("a push of new things", () => {
    it("makes nothing that the tracking file could not hold", async () => {
      // On some disks these are one folder. There, both get its one name
      put(folder, { "Docs/AGENTS.md": "a" });
      put(folder, { "docs/CLAUDE.md": "b" });
      const one = fs.existsSync(join(folder, "Docs/CLAUDE.md"));
      const done = await push(context(), { ...here(), what: ["Docs/AGENTS.md", "docs/CLAUDE.md"] }).catch((e: Problem) => e);
      if (one) {
        expect(tracked().map((e: { targets: string[] }) => e.targets[0])).toEqual(["Docs/AGENTS.md", "Docs/CLAUDE.md"]);
        await status(context(), here());
      } else {
        expect((done as Problem).code).toBe("clash");
        expect(await rt.db.item.count()).toBe(0);
        await push(context(), { ...here(), what: ["Docs/AGENTS.md"] });
        expect((await refusal(push(context(), { ...here(), what: ["docs/CLAUDE.md"] }))).code).toBe("clash");
        expect(await rt.db.item.count()).toBe(1);
      }
    });

    it("needs a yes for files whose names stand for secrets, and lists what goes up for the first time", async () => {
      put(folder, tree_(A, { "SKILL.md": head("tidy"), ".env": "DATABASE_URL=x\n", ".env.example": "DATABASE_URL=\n" }));
      const refused = await refusal(push(context(), { ...here(), what: [A] }));
      expect([refused.code, refused.line.includes(".env"), refused.line.includes("--yes"), await rt.db.item.count()]).toEqual(["needs_answer", true, true, 0]);
      fs.rmSync(join(folder, A, ".env"));
      await push(context(), { ...here(), what: [A] });
      expect(told.join("\n")).toMatch(/\.env\.example[\s\S]*SKILL\.md/);

      put(folder, tree_(A, { "SKILL.md": head("tidy", "Two\n"), "certs/own.key": "x", "notes.md": "n" }));
      told = [];
      expect((await push(context(), here())).refused[0].line).toContain("certs/own.key");
      answers = [true];
      await push(context(), { ...here(), what: [A] });
      expect(asked.at(-1)).toContain("certs/own.key");
      put(folder, tree_(A, { "more.md": "m", "SKILL.md": head("tidy", "Three\n") }));
      told = [];
      await push(context(), { ...here(), what: [A] });
      // Only what is new there, not every file that changed
      expect(told.join("\n")).toContain("more.md");
      expect(told.join("\n")).not.toContain("SKILL.md");
    });
    it("asks about a note that looks like a secret", async () => {
      put(folder, { "AGENTS.md": "a" });
      const refused = await refusal(push(context(), { ...here(), what: ["AGENTS.md"], note: `for ghp_${"a".repeat(36)}` }));
      expect([refused.code, refused.line.includes("ghp_"), await rt.db.item.count()]).toEqual(["needs_answer", false, 0]);
    });

    it("tells what it saved when the network fails after that", async () => {
      put(folder, { "AGENTS.md": "a", "CLAUDE.md": "b" });
      let posts = 0;
      server.before = (request) => { if (request.method !== "POST" || ++posts < 2) return false; request.socket.destroy(); return true; };
      const got = await m.run(folder, ["push", "AGENTS.md", "CLAUDE.md", "--json"], { LYNXPROMPT_TOKEN: mine.bearer! });
      expect(got).toMatchObject({ status: 2, json: { ok: false, error: { code: "network" }, at: "CLAUDE.md", items: [{ result: "created", targets: ["AGENTS.md"], version: 1 }], refused: [] } });
      expect(got.json.items[0].id).toBe(tracked()[0].id);

      posts = 0;
      put(folder, { "GEMINI.md": "c" });
      const stopped = await refusal(push(context(), { ...here(), what: ["GEMINI.md", "CLAUDE.md"] }));
      expect(stopped).toMatchObject({ code: "network", at: "CLAUDE.md", pushed: [{ targets: ["GEMINI.md"] }], refused: [] });
    });
  });

  describe("a diff", () => {
    it("takes two names for one copy", async () => {
      await both();
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "x\n") });
      expect(await diff(context(), { ...here(), what: [A, `${A}/SKILL.md`] })).toHaveLength(1);
    });
    it("names an item that the server does not show", async () => {
      const id = await make(skill());
      await pull(context(), { ...here(), what: [id], to: [A] });
      await rt.db.item.deleteMany();
      expect(await diff(context(), here())).toEqual([{ id, name: null, kind: "skill", version: null, target: A, files: [], unavailable: true }]);
      const got = await m.run(folder, ["diff"], { LYNXPROMPT_TOKEN: mine.bearer! });
      expect(got.out).toContain(`${A}: not compared`);
      expect(got.out).not.toContain("No differences");
    });
  });

  describe("two commands at once in one folder", () => {
    it("never wait for a question or for the server", async () => {
      const id = await both(file("old", "1"));
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))], ["old"]);
      const held: string[] = [];
      const look = () => { held.push(...fs.readdirSync(join(folder, ".lynxprompt")).filter((f) => f.startsWith(".lock"))); };
      server.before = () => { look(); return false; };
      answers = [look];
      await pull(context(), here());
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "Three\n") });
      await push(context(), { ...here(), what: [A] });
      expect([held, asked.length, tracked()[0].version]).toEqual([[], 1, 3]);
    });
    it("wait for each other, and lose no link", async () => {
      const id = await make(skill());
      const other = await make([file("AGENTS.md", "x")], "instructions", { repositoryPath: "" });
      put(folder, { ".lynxprompt/x": "" });
      const token_ = { LYNXPROMPT_TOKEN: mine.bearer! };
      for (let round = 0; round < 3; round++) {
        for (const path of [".agents", "AGENTS.md", ".lynxprompt/items.json"]) fs.rmSync(join(folder, path), { recursive: true, force: true });
        const got = await Promise.all([m.run(folder, ["pull", id, "--to", A], token_), m.run(folder, ["pull", other], token_)]);
        const done = [id, other].filter((_, i) => got[i].status === 0);
        expect(done.length).toBeGreaterThan(0);
        expect(tracked().map((e: { id: string }) => e.id).sort()).toEqual(done.sort());
        for (const { status: code, err } of got) if (code !== 0) expect(err).toContain("Run the command again");
      }
      expect(fs.readdirSync(join(folder, ".lynxprompt")).sort()).toEqual(["items.json", "x"]);
    }, 60_000);
  });
});

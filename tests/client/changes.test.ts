// @vitest-environment node
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { LIMITS, writeZip, type FileContent } from "../../packages/core/src";
import { diff, Problem, pull, push, PushStopped, Settings, status, type Context } from "../../packages/client/src";
import { oldChecksum } from "../../packages/client/src/old";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "../server/databases";
import { call, collection, endWorld, file, item, person, publicNow, token, world, type As, type Person } from "../server/world";
import { get, Machine, put, serve, tree, type Served } from "./serve";

// What pull and push do to the files that lie here: nothing goes that the
// person was not shown, and a command that stopped can be run again.

// Runs before a file gets its name or goes, and can fail in its place
const disk = vi.hoisted(() => ({ before: null as null | ((path: string) => void), after: null as null | ((path: string) => void) }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const around = (path: string, work: () => void) => { disk.before?.(path); work(); disk.after?.(path); };
  return { ...real, renameSync: (from: string, to: string) => around(to, () => real.renameSync(from, to)), unlinkSync: (path: string) => around(path, () => real.unlinkSync(path)) };
});
/** The disk is full once, at the file whose path ends so, or when it is written for the nth time. */
const failOnce = (end: string, nth = 1) => {
  disk.before = (path) => {
    if (!path.endsWith(join(end)) || --nth) return;
    disk.before = null;
    throw Object.assign(new Error("full"), { code: "ENOSPC" });
  };
};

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
  /** The places that the tracking file holds back, because a value may lie there. */
  const held = (at = folder) => JSON.parse(get(at, ".lynxprompt/items.json")).items.flatMap((e: { filled?: string[] }) => e.filled ?? []);
  /** Types a command that a message recommends, as it stands. */
  const type = async (text: string, on = m, cwd = folder) => {
    // `status` and `diff` are not what goes on
    const found = /`lynxp (pull|push) ([^`]*)`/.exec(text);
    if (!found) throw new Error(`No command in: ${text}`);
    const words = [...found[2].matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((w) => w[1] ?? w[2] ?? w[3]);
    const { values, positionals } = parseArgs({ args: words, allowPositionals: true, options: { user: { type: "boolean", short: "g" }, to: { type: "string", multiple: true }, item: { type: "string" }, replace: { type: "boolean" }, keep: { type: "boolean" }, yes: { type: "boolean" } } });
    return found[1] === "pull" ? pull(context(on), { ...values, cwd, what: positionals }) : push(context(on), { ...values, cwd, what: positionals });
  };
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
    server.before = server.after = disk.before = disk.after = null;
    machines.splice(0).forEach((x) => x.remove());
  });

  it("sends an agent whose description is longer than the server takes, and cuts it as the website does", async () => {
    const path = ".claude/agents/long.md";
    const about = "é".repeat(LIMITS.descriptionCharacters);
    const agent = (description: string) => `---\nname: long\ndescription: ${description}\n---\nText\n`;
    const now = async (id: string) => (await call(me.session, "GET", `/items/${id}`)).body;
    put(folder, { [path]: agent(`${about}x`) });
    const { pushed: [{ id }] } = await push(context(), { ...here(), what: [path], yes: true });
    expect((await now(id)).description).toBe(about);
    // The cut one still counts as the one of the file, so it follows
    put(folder, { [path]: agent("Short.") });
    await push(context(), { ...here(), what: [path], yes: true });
    expect(await now(id)).toMatchObject({ version: 2, description: "Short." });
  });
  it("changes the name of a skill with its file, and never the one of another item", async () => {
    const text = (name: string) => `---\nname: ${name}\ndescription: ${name}\n---\nText\n`;
    const now = async (id: string) => (await call(me.session, "GET", `/items/${id}`)).body;
    // Both have the name of their file, and the text happens to say the same
    for (const [path, description] of [[".claude/agents/reviewer.md", "other"], ["AGENTS.md", null]] as const) {
      const name = path.split("/").at(-1)!;
      put(folder, { [path]: text(name) });
      const { pushed: [{ id }] } = await push(context(), { ...here(), what: [path], yes: true });
      put(folder, { [path]: text("other") });
      await push(context(), { ...here(), what: [path], yes: true });
      expect(await now(id), path).toMatchObject({ version: 2, name, description });
    }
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

    it.skipIf(windows)("change the execute permission only after a yes", async () => {
      await both(file("bin", "echo\n", true));
      fs.chmodSync(join(folder, A, "bin"), 0o644);
      const refused = await refusal(push(context(), { ...here(), what: [A] }));
      expect([refused.code, refused.line.includes(`${B}/bin`), fs.statSync(join(folder, B, "bin")).mode & 0o111]).toEqual(["needs_answer", true, 0o111]);
      await push(context(), { ...here(), what: [A], yes: true });
      expect([told.join("\n").includes(`${B}/bin`), fs.statSync(join(folder, B, "bin")).mode & 0o111]).toEqual([true, 0]);
    });

    it("are named when they get the new version", async () => {
      await both();
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "Two\n") });
      await push(context(), { ...here(), what: [A] });
      expect(told.join("\n")).toContain(`${B}/SKILL.md`);
      expect(get(folder, `${B}/SKILL.md`)).toBe(head("tidy", "Two\n"));
    });

    it("get no right to send from here", async () => {
      const id = await both();
      const { next, there } = clone();
      await pull(context(next), { cwd: there, what: [id], to: [B] });
      put(there, { [`${A}/SKILL.md`]: head("tidy", "Two\n") });
      await push(context(next), { cwd: there, what: [A], item: id });
      expect(get(there, `${B}/SKILL.md`)).toBe(head("tidy", "Two\n"));
      put(there, { [`${B}/SKILL.md`]: head("tidy", "Three\n") });
      const refused = await refusal(push(context(next), { cwd: there, what: [B] }));
      expect([refused.code, refused.line.includes("--item"), (await current(id)).version]).toEqual(["needs_answer", true, 2]);
    });

    it("are still behind for the next push when one could not be written", async () => {
      const id = await both(file("notes", "1"));
      fs.rmSync(join(folder, A, "notes"));
      put(folder, { "AGENTS.md": "a" });
      failOnce(`${B}/notes`);
      const { pushed, refused } = await push(context(), { ...here(), what: [A, "AGENTS.md"], yes: true });
      expect([pushed.map((p) => p.targets[0]), refused[0].details]).toEqual([["AGENTS.md"], { done: [], saved: { id, name: "tidy", version: 2 }, target: A }]);
      expect(tracked().map((e: { version: number }) => e.version)).toEqual([1, 1]);
      expect((await push(context(), { ...here(), what: [A], yes: true })).pushed[0]).toMatchObject({ version: 2, sent: [] });
      expect(fs.existsSync(join(folder, B, "notes"))).toBe(false);
      expect((await status(context(), here())).clean).toBe(true);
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

  describe("a change in one of two copies", () => {
    const two = head("tidy", "Two\n");
    const change = (at: string, text: string) => put(folder, { [`${at}/SKILL.md`]: head("tidy", text) });

    it.each([A, B])("is what a push without a name sends, from %s", async (at) => {
      const id = await both();
      change(at, "Two\n");
      expect(await push(context(), here())).toMatchObject({ pushed: [{ id, version: 2, sent: ["SKILL.md"] }], refused: [] });
      expect([A, B].map((t) => get(folder, `${t}/SKILL.md`))).toEqual([two, two]);
      expect((await status(context(), here())).clean).toBe(true);
      // A file that only one copy has is a change too
      put(folder, { [`${at}/notes`]: "new" });
      expect(await push(context(), here())).toMatchObject({ pushed: [{ version: 3, sent: ["notes"] }], refused: [] });
      expect([A, B].map((t) => get(folder, `${t}/notes`))).toEqual(["new", "new"]);
    });

    it("does not keep a pull from the other items, and the pull says how to undo it", async () => {
      await both();
      const other = await make([file("AGENTS.md", "One\n")], "instructions");
      await pull(context(), { ...here(), what: [other], to: ["AGENTS.md"] });
      await save(other, 1, [file("AGENTS.md", "Two\n")]);
      change(B, "Two\n");
      told = [];
      expect((await pull(context(), here())).map((i) => i.result).sort()).toEqual(["changed here", "updated"]);
      expect([get(folder, "AGENTS.md"), get(folder, `${B}/SKILL.md`)]).toEqual(["Two\n", two]);
      const [said] = told.filter((t) => t.includes("is changed here"));
      expect(said).toContain(`${B} is changed here, and the server has nothing newer: SKILL.md. To undo that, run \`lynxp pull ${B} --replace\`.`);
      await type(said);
      expect((await status(context(), here())).clean).toBe(true);
    });

    it("is undone by the commands that status shows, one for each changed copy", async () => {
      const undo = async () => (await status(context(), here())).items[0].notes.filter((n) => n.includes("To undo"));
      const id = await both(file("notes", "1"));
      expect(await undo()).toEqual([]);
      // A pull leaves a file alone that the link does not know, so there is no command for it
      put(folder, { [`${A}/own`]: "own" });
      expect([(await status(context(), here())).items[0].local, await undo()]).toEqual(["copies differ", []]);
      fs.rmSync(join(folder, A, "own"));
      change(A, "Two\n");
      change(B, "Three\n");
      fs.rmSync(join(folder, B, "notes"));
      expect((await refusal(pull(context(), { ...here(), what: [id], replace: true }))).code).toBe("conflict");
      const said = await undo();
      expect(said).toEqual([A, B].map((at) => `To undo your changes, run \`lynxp pull ${at} --replace\`.`));
      expect((await m.run(folder, ["status"], { LYNXPROMPT_TOKEN: mine.bearer! })).out).toContain(said[1]);
      for (const text of said) await type(text);
      expect([(await status(context(), here())).clean, get(folder, `${B}/notes`)]).toEqual([true, "1"]);
      // The same change in both copies is undone in each
      change(A, "Two\n");
      change(B, "Two\n");
      for (const text of await undo()) await type(text);
      expect((await status(context(), here())).clean).toBe(true);
    });

    it("goes on without its name when the disk stopped it at a third copy", async () => {
      const C = "tools/.agents/skills/tidy";
      const three = async () => {
        const id = await make(skill());
        await pull(context(), { ...here(), what: [id], to: [A, B, C] });
        change(A, "Two\n");
        failOnce(`${C}/SKILL.md`);
        expect((await push(context(), here()).then((r) => r.refused[0], (e) => e)).line).toContain("Then run the same push again.");
        expect([A, B, C].map((t) => get(folder, `${t}/SKILL.md`) === two)).toEqual([true, true, false]);
        return id;
      };
      const id = await three();
      expect(await push(context(), here())).toMatchObject({ pushed: [{ id, version: 2, sent: [] }], refused: [] });
      expect(get(folder, `${C}/SKILL.md`)).toBe(two);
      expect([(await status(context(), here())).clean, (await current(id)).version]).toEqual([true, 2]);
      // What the last copy has of its own is still a question
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(join(folder, ".git"), { recursive: true });
      const next = await three();
      change(C, "Mine\n");
      expect((await push(context(), here())).refused).toMatchObject([{ code: "copies_differ" }]);
      expect([get(folder, `${C}/SKILL.md`), (await current(next)).version]).toEqual([head("tidy", "Mine\n"), 2]);
    });

    it("is a conflict when the server has a newer version, and nothing is replaced", async () => {
      const id = await both();
      await save(id, 1, [file("SKILL.md", head("tidy", "Server\n"))]);
      change(B, "Two\n");
      for (const refused of [await refusal(pull(context(), here())), (await push(context(), here())).refused[0]]) {
        expect([refused.code, refused.line.includes(`\`lynxp diff ${B}\``)]).toEqual(["conflict", true]);
        // What --keep does, and what the push after it does
        expect(refused.line).toContain(`\`lynxp pull ${B} --keep\` keeps only the files that you changed, and the next push replaces the server's with them.`);
      }
      expect([get(folder, `${B}/SKILL.md`), (await current(id)).version]).toEqual([two, 2]);
    });

    it.each([[A, null], [B, null], [B, "An edit of the old text\n"]])("is not sent when git brought a newer version of the other copy: %s, edited %j", async (old, text) => {
      const other = old === A ? B : A;
      const id = await both();
      // Someone else pushes version 2, and git brings the link and the one copy that it tracks
      await save(id, 1, [file("SKILL.md", two)]);
      const { next, there } = clone();
      await pull(context(next), { cwd: there, what: [id], to: [A, B] });
      put(folder, { ".lynxprompt/items.json": get(there, ".lynxprompt/items.json"), [`${other}/SKILL.md`]: two });
      if (text !== null) change(old, text);
      const before = get(folder, `${old}/SKILL.md`);
      const [refused] = (await push(context(), here())).refused;
      expect([refused?.code, (await current(id)).version, get(folder, `${other}/SKILL.md`)]).toEqual(["copies_differ", 2, two]);
      const said = `${old} differs from version 2: SKILL.md. This copy may be out of date, or have changes of yours. Compare with \`lynxp diff ${old}\`. To bring it up to date, run \`lynxp pull ${old} --replace\`. That undoes your changes there.`;
      expect(refused.line).toContain(`${said} To send it as it is, run \`lynxp push ${old} --item ${id}\`.`);
      told = [];
      expect(await pull(context(), here())).toMatchObject([{ result: "changed here" }]);
      expect(told.join()).toContain(said);
      expect(get(folder, `${old}/SKILL.md`)).toBe(before);
      await type(refused.line);
      expect([(await status(context(), here())).clean, get(folder, `${old}/SKILL.md`)]).toEqual([true, two]);
      // From here on an edit of either copy goes without its name again
      for (const [i, at] of [other, old].entries()) {
        change(at, `Edit ${i}\n`);
        expect(await push(context(), here())).toMatchObject({ pushed: [{ version: 3 + i }], refused: [] });
      }
    });

    it("is named when it may only have a file that a newer version deleted", async () => {
      const id = await both(file("notes", "1"));
      await save(id, 1, [], ["notes"]);
      const { next, there } = clone();
      await pull(context(next), { cwd: there, what: [id], to: [A, B], yes: true });
      put(folder, { ".lynxprompt/items.json": get(there, ".lynxprompt/items.json") });
      fs.rmSync(join(folder, A, "notes"));
      const [refused] = (await push(context(), here())).refused;
      expect([refused.code, (await current(id)).version]).toEqual(["copies_differ", 2]);
      expect(refused.line).toContain("Version 2 does not have notes. A pull leaves it there, so delete it if you do not need it.");
      expect(refused.line).not.toContain("lynxp pull");
      fs.rmSync(join(folder, B, "notes"));
      expect(await push(context(), here())).toEqual({ pushed: [], refused: [] });
      // An own file is a change again, also after the next version came
      put(folder, { [`${B}/own`]: "own" });
      await save(id, 2, [file("log", "1")]);
      await pull(context(), here());
      expect(await push(context(), here())).toMatchObject({ pushed: [{ version: 4, sent: ["own"] }], refused: [] });
    });

    it("is sent without its name after a pull with --keep", async () => {
      const id = await both(file("notes", "1"));
      await save(id, 1, [file("notes", "2")]);
      change(B, "Two\n");
      await pull(context(), { ...here(), what: [B], keep: true });
      expect(await push(context(), here())).toMatchObject({ pushed: [{ version: 3, sent: ["SKILL.md"] }], refused: [] });
      expect([A, B].map((t) => [get(folder, `${t}/SKILL.md`), get(folder, `${t}/notes`)])).toEqual([[two, "2"], [two, "2"]]);
    });

    it.each([2, 3])("may still be an old one after a pull with --keep, with version %i on the server", async (version) => {
      const id = await both();
      await save(id, 1, [file("SKILL.md", two)]);
      const { next, there } = clone();
      await pull(context(next), { cwd: there, what: [id], to: [A, B] });
      put(folder, { ".lynxprompt/items.json": get(there, ".lynxprompt/items.json"), [`${A}/SKILL.md`]: two });
      if (version === 3) {
        await save(id, 2, [file("extra", "1")]);
        const { line } = await refusal(pull(context(), here()));
        expect(line).toContain(`${B} differs from version 2, and the server has version 3. This copy may be out of date, or have changes of yours. Here: ${B}/SKILL.md. Compare with \`lynxp diff ${B}\`.`);
        expect(line).toContain(`and a push that names ${B} replaces the server's with them.`);
        expect((await refusal(push(context(), { ...here(), what: [B] }))).line).toContain("This copy may be out of date");
      }
      told = [];
      expect(await pull(context(), { ...here(), what: [B], keep: true })).toMatchObject([{ result: "kept", version }]);
      expect(told.join()).toContain(`What was kept in ${B} may be out of date. Before you push it, look at it with \`lynxp diff ${B}\`.`);
      const [refused] = (await push(context(), here())).refused;
      expect([refused?.code, (await current(id)).version, get(folder, `${A}/SKILL.md`)]).toEqual(["copies_differ", version, two]);
      // Its name is the answer
      expect(await push(context(), { ...here(), what: [B] })).toMatchObject({ pushed: [{ version: version + 1, sent: ["SKILL.md"] }], refused: [] });
      expect(get(folder, `${A}/SKILL.md`)).toBe(head("tidy"));
    });

    it("is not called old when it was made before the second copy, and the pull says what would undo it", async () => {
      const id = await make(skill());
      await pull(context(), { ...here(), what: [id], to: [A] });
      change(A, "Mine\n");
      await pull(context(), { ...here(), what: [id], to: [B] });
      told = [];
      expect(await pull(context(), here())).toMatchObject([{ result: "changed here" }]);
      expect(told.join()).toContain(`${A} differs from version 1: SKILL.md. This copy may be out of date, or have changes of yours. Compare with \`lynxp diff ${A}\`. To bring it up to date, run \`lynxp pull ${A} --replace\`. That undoes your changes there.`);
      expect(told.join()).not.toContain("this machine did not");
      expect(get(folder, `${A}/SKILL.md`)).toBe(head("tidy", "Mine\n"));
      const [refused] = (await push(context(), here())).refused;
      expect(refused.line).toContain(`To send it as it is, run \`lynxp push ${A} --item ${id}\`.`);
      await type(refused.line.slice(refused.line.indexOf("To send it")));
      expect([(await current(id)).version, get(folder, `${B}/SKILL.md`)]).toEqual([2, head("tidy", "Mine\n")]);
    });

    it("is undone in every copy by the commands that a pull shows when all have the same change", async () => {
      await both();
      change(A, "Two\n");
      change(B, "Two\n");
      told = [];
      expect(await pull(context(), here())).toMatchObject([{ result: "changed here" }]);
      const [said] = told.filter((t) => t.includes("changed here"));
      expect(said).toContain(`${A}, ${B} are changed here, and the server has nothing newer: SKILL.md.`);
      const commands = said.match(/`lynxp [^`]*`/g)!;
      expect(commands).toEqual([A, B].map((at) => `\`lynxp pull ${at} --replace\``));
      for (const command of commands) await type(command);
      expect((await status(context(), here())).clean).toBe(true);
    });

    it("is not a copy that is gone: a pull brings it back, and a push names the one that is here", async () => {
      const id = await both();
      fs.rmSync(join(folder, A), { recursive: true });
      const [refused] = (await push(context(), here())).refused;
      expect([refused.code, refused.line.includes(`lynxp push ${B} --item ${id}`)]).toEqual(["copies_differ", true]);
      expect(await pull(context(), here())).toMatchObject([{ result: "updated", written: [`${A}/SKILL.md`] }]);
      expect((await status(context(), here())).clean).toBe(true);
    });
  });

  describe("a command that a message recommends works as it stands", () => {
    const plain_ = head("tidy", "[[NAME]]\n");
    const filledAt = async (to: string[]) => {
      const id = await make([file("SKILL.md", plain_)]);
      await pull(context(), { ...here(), what: [id], to, values: { NAME: "LocalValue" } });
      return id;
    };

    it("for a skill that got another name", async () => {
      const id = await filledAt([A]);
      const next = ".agents/skills/tidy2";
      put(folder, { [`${A}/SKILL.md`]: "edited" });
      await save(id, 1, [file("SKILL.md", head("tidy2"))]);
      const messages = [
        (await refusal(push(context(), { ...here(), what: [A] }))).line, (await status(context(), here())).items[0].notes.join("\n"),
        (await refusal(pull(context(), { ...here(), what: [id], replace: true }))).line,
        (await refusal(pull(context(), here()))).line.split("To go on without")[1],
      ];
      const before = file_();
      for (const text of messages) {
        await type(text);
        expect([get(folder, `${next}/SKILL.md`), tracked()[0].targets, held()]).toEqual([head("tidy2"), [next], [A]]);
        fs.rmSync(join(folder, next), { recursive: true });
        put(folder, { ".lynxprompt/items.json": before });
      }
    });

    it("on a second machine without a terminal, with two copies", async () => {
      const id = await filledAt([A, B]);
      put(folder, { [`${B}/SKILL.md`]: "edited" });
      const { next, there } = clone();
      for (const text of [(await refusal(push(context(next), { cwd: there, what: [B] }))).line, (await refusal(pull(context(next), { cwd: there, what: [id], replace: true }))).line]) {
        const { next: other, there: at } = clone();
        await type(text, other, at);
        expect([get(at, `${A}/SKILL.md`), get(at, `${B}/SKILL.md`), held(at)]).toEqual([plain_, plain_, []]);
      }
    });

    it("for the files of the home folder, from a project with the same item", async () => {
      const id = await make([file("SKILL.md", plain_)]);
      await pull(context(), { ...here(), what: [id], to: [A] });
      await pull(context(), { ...here(), user: true, what: [id], to: [`~/${A}`], values: { NAME: "LocalValue" } });
      put(folder, { [`${A}/SKILL.md`]: "mine" });
      put(m.home, { [`${A}/SKILL.md`]: "edited" });
      await type((await refusal(push(context(), { ...here(), user: true, what: [`~/${A}`] }))).line);
      expect([get(folder, `${A}/SKILL.md`), get(m.home, `${A}/SKILL.md`)]).toEqual(["mine", plain_]);
    });

    it("from a folder below the project, and with a name that a shell would split", async () => {
      const id = await make([file("own file.md", "One\n")], "instructions");
      await pull(context(), { ...here(), what: [id], to: [".claude/commands/own file.md"] });
      put(folder, { ".claude/commands/own file.md": "Mine\n" });
      await save(id, 1, [file("own file.md", "Two\n")]);
      const cwd = join(folder, ".claude");
      const refused = await refusal(pull(context(), { cwd, what: [id] }));
      expect(refused.line).toMatch(/lynxp diff ['"]commands\/own file.md['"]/);
      await type(refused.line, m, cwd);
      expect(get(folder, ".claude/commands/own file.md")).toBe("Two\n");
    });

    it("for a file whose name starts with a dash", async () => {
      const [place, cwd] = [".claude/commands/-draft.md", join(folder, ".claude/commands")];
      const id = await make([file("-draft.md", "[[NAME]]\n")], "instructions");
      await pull(context(), { ...here(), what: [id], to: [place], values: { NAME: "LocalValue" } });
      put(folder, { [place]: "Mine\n" });
      await type((await refusal(push(context(), { cwd, what: ["./-draft.md"] }))).line, m, cwd);
      expect(get(folder, place)).toBe("[[NAME]]\n");
      // As the only word too, not as the value of an option
      put(folder, { [place]: "Mine\n" });
      await save(id, 1, [file("-draft.md", "Two\n")]);
      expect((await refusal(pull(context(), { cwd, what: [id] }))).line).toContain("`lynxp diff ./-draft.md`");
    });

    it("for two copies that differ", async () => {
      const id = await both();
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "Two\n"), [`${B}/SKILL.md`]: head("tidy", "Other\n") });
      const { next, there } = clone();
      const [refused] = (await push(context(next), { cwd: there })).refused;
      const more = await refusal(type(refused.line, next, there));
      // This machine never wrote at the other copy, and only a pull agrees to that
      await type(more.line, next, there);
      await type(more.line.split(", and then")[1], next, there);
      expect([get(there, `${A}/SKILL.md`), get(there, `${B}/SKILL.md`), (await current(id)).version]).toEqual([head("tidy", "Two\n"), head("tidy", "Two\n"), 2]);
    });

    it("after a push that saved something new and could not link it", async () => {
      put(folder, tree_(A, { "SKILL.md": head("tidy") }));
      failOnce("items.json");
      const failed = await refusal(push(context(), { ...here(), what: [A], yes: true }));
      await type(failed.line);
      expect([await rt.db.item.count(), tracked()[0].targets]).toEqual([1, [A]]);
      expect((await status(context(), here())).clean).toBe(true);
    });
  });

  describe("values that were filled in", () => {
    it("stay here while one copy may still hold them", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" } });
      await pull(context(), { ...here(), what: [id], to: [A], values: { UNUSED: "x" }, replace: true });
      expect(get(folder, `${B}/SKILL.md`)).toContain("LocalValue");
      const refused = await refusal(push(context(), { ...here(), what: [B], yes: true }));
      expect([refused.code, refused.line.includes(`lynxp pull ${id} --to ${A} --to ${B} --replace`), refused.line.includes("copy it to another place")]).toEqual(["filled", true, true]);
      // A value that no file asks for takes nothing back
      await pull(context(), { ...here(), what: [id], values: { UNUSED: "x" }, replace: true });
      put(folder, { [`${B}/SKILL.md`]: head("tidy", "New\n") });
      expect((await refusal(push(context(), { ...here(), what: [B], yes: true }))).code).toBe("filled");
      expect((await current(id)).version).toBe(1);
      expect(held()).toEqual([A, B]);
    });

    it("go with --replace and without values, from every copy at once", async () => {
      const template = head("tidy", "[[NAME|One]] [[NAME|Two]]\n");
      const id = await make([file("SKILL.md", template), file("notes", "n")]);
      for (const what of [[id], [A], [`${B}/SKILL.md`]]) {
        await pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" }, replace: true });
        expect((await refusal(pull(context(), { ...here(), what: [id], to: [A] }))).line).toContain("--replace");
        await pull(context(), { ...here(), what, replace: true });
        expect([get(folder, `${A}/SKILL.md`), get(folder, `${B}/SKILL.md`), held()]).toEqual([template, template, []]);
        expect(tracked()[0]).not.toHaveProperty("filled");
        expect((await status(context(), here())).clean).toBe(true);
      }
      put(folder, { [`${B}/SKILL.md`]: head("tidy", "New\n") });
      await push(context(), { ...here(), what: [B] });
      expect((await current(id)).version).toBe(2);
    });

    it("stay here when the tracking file could not be written after them, also when the project moves", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A] });
      failOnce("items.json", 2);
      const failed = await refusal(pull(context(), { ...here(), what: [id], values: { NAME: "LocalValue" } }));
      expect([failed.code, failed.details.done, failed.line.includes("No file was changed")]).toEqual(["not_written", [".lynxprompt/items.json", `${A}/SKILL.md`], false]);
      expect([get(folder, `${A}/SKILL.md`).includes("LocalValue"), held()]).toEqual([true, [A]]);
      const moved = m.project("moved");
      fs.rmSync(moved, { recursive: true });
      fs.renameSync(folder, moved);
      folder = moved;
      for (const item_ of [undefined, id]) expect((await refusal(push(context(), { ...here(), what: [A], item: item_, yes: true }))).code).toBe("filled");
      expect((await push(context(), { ...here(), yes: true })).refused[0].code).toBe("filled");
      expect((await current(id)).version).toBe(1);
      await type((await refusal(push(context(), { ...here(), what: [A] }))).line);
      expect([get(folder, `${A}/SKILL.md`), held()]).toEqual([head("tidy", "[[NAME]]\n"), []]);
    });

    it("are written only after the tracking file names every place", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      for (const linked of [false, true]) {
        if (linked) await pull(context(), { ...here(), what: [id], to: [A, B] });
        const before = tree(folder);
        failOnce("items.json");
        const fail = disk.before!;
        // Not even in a file that waits for its name
        let early = "";
        disk.before = (path) => { if (path.endsWith("items.json")) early ||= JSON.stringify(tree(folder)); fail(path); };
        const refused = await refusal(pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" } }));
        expect([refused.code, refused.line.includes("No file was changed"), tree(folder)]).toEqual(["not_written", true, before]);
        expect([early.includes(".tmp"), early.includes("LocalValue")]).toEqual([true, false]);
        // Killed at the first file: the link is there, and the same command finishes it
        failOnce(`${A}/SKILL.md`);
        await refusal(pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" } }));
        expect([held(), tracked()[0].files[0].local, tracked()[0].version]).toEqual([[A, B], linked ? undefined : expect.any(String), 1]);
        if (!linked) expect((await status(context(), here())).items[0].local).toBe("missing");
        await pull(context(), { ...here(), what: [id], values: { NAME: "LocalValue" } });
        expect([get(folder, `${A}/SKILL.md`), get(folder, `${B}/SKILL.md`), held()]).toEqual([head("tidy", "LocalValue\n"), head("tidy", "LocalValue\n"), [A, B]]);
        expect(JSON.stringify(tree(m.home)) + file_()).not.toContain("LocalValue");
        fs.rmSync(folder, { recursive: true });
        m.project("p");
      }
    });

    it("hold a single file back while one lies beside it", async () => {
      const id = await make([file("AGENTS.md", "[[NAME]]\n")], "instructions", { repositoryPath: "" });
      await pull(context(), { ...here(), what: [id], values: { NAME: "LocalValue" } });
      put(folder, { ".lynxp-0123456789abcdef.tmp": "LocalValue" });
      await pull(context(), { ...here(), what: [id], replace: true });
      expect([held(), told.join("\n").includes(".lynxp-0123456789abcdef.tmp"), get(folder, "AGENTS.md")]).toEqual([["AGENTS.md"], true, "[[NAME]]\n"]);
    });

    it("go in one reset, whatever this run itself has beside a place", async () => {
      const id = await make([file("AGENTS.md", "[[NAME]]\n")], "instructions", { repositoryPath: "" });
      await pull(context(), { ...here(), what: [id], values: { NAME: "LocalValue" } });
      const [entry] = tracked();
      // The new tracking file waits for its name beside this one
      put(folder, { ".lynxprompt/items.json": JSON.stringify({ format: 2, server: server.url, items: [{ ...entry, filled: ["AGENTS.md", ".lynxprompt/other"] }] }) });
      await pull(context(), { ...here(), what: [id], replace: true });
      expect(held()).toEqual([]);
    });

    it("are looked for in every file, and the message names all of them", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n")), file("notes", "n")]);
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      const own = Array.from({ length: 13 }, (_, i) => `${A}/own${i}`);
      put(folder, Object.fromEntries(own.map((path) => [path, "mine"])));
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))], ["notes"]);
      const { line: text } = await refusal(push(context(), { ...here(), what: [A] }));
      expect([text.includes("asks before it deletes"), text.includes("--yes"), /`lynxp pull[^`]*--yes/.test(text)]).toEqual([true, true, false]);
      expect((await refusal(type(text))).line).toContain(`${A}/notes`);
      await pull(context(), { ...here(), what: [id], replace: true, yes: true });
      expect(own.filter((path) => !told.at(-1)!.includes(path))).toEqual([]);
    });

    it("stay here on another machine when a copy gets them during the question", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A, B] });
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      const { next, there } = clone();
      const inB = () => get(there, `${B}/SKILL.md`).includes("LocalValue");
      let copied = false;
      answers = [() => { fs.copyFileSync(join(there, A, "SKILL.md"), join(there, B, "SKILL.md")); copied = inB(); }];
      await pull(context(next), { cwd: there, what: [A], values: { UNUSED: "x" } }).catch(() => {});
      expect([copied, inB(), held(there)]).toEqual([true, true, [A, B]]);
      await pull(context(next), { cwd: there, what: [id], to: [A], values: { UNUSED: "x" }, replace: true });
      expect((await refusal(push(context(next), { cwd: there, what: [B], item: id, yes: true }))).code).toBe("filled");
      expect((await current(id)).version).toBe(1);
    });

    it("stay here when the skill got another name, and when a file did", async () => {
      const id = await make([file("SKILL.md", head("tidy")), file("notes", "[[NAME]]\n")]);
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      // A new name for the file: the server's files come back, and this one is nobody's
      fs.renameSync(join(folder, A, "notes"), join(folder, A, "backup"));
      await pull(context(), { ...here(), what: [id], replace: true });
      expect(told.at(-1)).toContain(`${A}/backup`);
      expect((await refusal(push(context(), { ...here(), what: [A], yes: true }))).code).toBe("filled");

      const next = ".agents/skills/tidy2";
      await save(id, 1, [file("SKILL.md", head("tidy2"))]);
      await pull(context(), { ...here(), what: [id], to: [next], values: { NAME: "LocalValue" }, yes: true });
      expect((await refusal(push(context(), { ...here(), what: [A], yes: true }))).code).toBe("filled");
      // The new place is free again, and the old one stays held as long as the file is there
      await pull(context(), { ...here(), what: [id], replace: true });
      expect([tracked()[0].targets, held(), told.at(-1)!.includes(`${A}/backup`)]).toEqual([[next], [A], true]);
      expect((await refusal(push(context(), { ...here(), what: [A], yes: true }))).code).toBe("filled");
      expect(await rt.db.item.count()).toBe(1);
      put(folder, { [`${next}/notes`]: "mine" });
      await push(context(), { ...here(), what: [next], item: id });
      expect((await current(id)).version).toBe(3);
      // Nothing is left there, so the next reset lets it go
      fs.rmSync(join(folder, A), { recursive: true });
      await pull(context(), { ...here(), what: [id], replace: true });
      expect(held()).toEqual([]);
    });

    it("stay at the old place of a skill on a machine that did not fill them in", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      const { next, there } = clone();
      const to = ".agents/skills/tidy2";
      await save(id, 1, [file("SKILL.md", head("tidy2"))]);
      await pull(context(next), { cwd: there, what: [id], to: [to], replace: true, yes: true });
      expect(held(there)).toEqual([A]);
      expect((await refusal(push(context(next), { cwd: there, what: [A], yes: true }))).code).toBe("filled");
    });

    it("go from a place that lost its link too, after a question where nobody agreed to it", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" } });
      const [entry] = tracked();
      put(folder, { ".lynxprompt/items.json": JSON.stringify({ format: 2, server: server.url, items: [{ ...entry, targets: [B] }] }) });
      const { next, there } = clone();
      const refused = await refusal(pull(context(next), { cwd: there, what: [id], to: [B], replace: true }));
      expect([refused.code, refused.line.includes(A), get(there, `${A}/SKILL.md`).includes("LocalValue")]).toEqual(["needs_answer", true, true]);
      await type(refused.line, next, there);
      expect([get(there, `${A}/SKILL.md`), held(there)]).toEqual([head("tidy", "[[NAME]]\n"), []]);
      await pull(context(), { ...here(), what: [id], replace: true });
      expect([get(folder, `${A}/SKILL.md`), held(), tracked()[0].targets]).toEqual([head("tidy", "[[NAME]]\n"), [], [B]]);
    });

    it("are not linked as the second copy of something new", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [B], values: { NAME: "x" } });
      const [entry] = tracked();
      put(folder, { ".lynxprompt/items.json": JSON.stringify({ format: 2, server: server.url, items: [{ ...entry, targets: [".agents/skills/other"] }] }), [`${A}/SKILL.md`]: get(folder, `${B}/SKILL.md`) });
      expect((await push(context(), { ...here(), what: [A], yes: true })).pushed[0].targets).toEqual([A]);
      expect(told.join("\n")).toContain(`${B} may hold values`);
    });

    it("stay in the list when the person links another folder to the item", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A, B], values: { NAME: "LocalValue" } });
      const [entry] = tracked();
      put(folder, { ".lynxprompt/items.json": JSON.stringify({ format: 2, server: server.url, items: [{ ...entry, targets: [A] }] }), ...tree_(".agents/skills/tidy2", { "SKILL.md": head("tidy2") }) });
      fs.rmSync(join(folder, A), { recursive: true });
      await push(context(), { ...here(), what: [".agents/skills/tidy2"], item: id, yes: true });
      expect([tracked()[0].targets, held()]).toEqual([[".agents/skills/tidy2"], [A, B]]);
      expect((await refusal(push(context(), { ...here(), what: [B], yes: true }))).code).toBe("filled");
    });

    it("are not repeated by a message", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A] });
      const { next, there } = clone();
      const { line: text } = await refusal(pull(context(next), { cwd: there, what: [id], values: { NAME: "LocalValue" } }));
      expect([/--vars ['"]NAME=<value>['"]/.test(text), text.includes("LocalValue")]).toEqual([true, false]);
    });

    it("block a push that a list from elsewhere names, and nothing is written for it", async () => {
      const id = await make(skill());
      await pull(context(), { ...here(), what: [id], to: [A] });
      const [entry] = tracked();
      for (const filled of [[".agents"], [`${A}/SKILL.md`], [`${A.toUpperCase()}`]]) {
        put(folder, { ".lynxprompt/items.json": JSON.stringify({ format: 2, server: server.url, items: [{ ...entry, filled }] }), [`${A}/SKILL.md`]: head("tidy", "New\n"), ".agents/own": "own" });
        expect((await refusal(push(context(), { ...here(), what: [A], item: id, yes: true }))).code).toBe("filled");
        const before = tree(folder);
        await pull(context(), { ...here(), what: [id], replace: true });
        const { ".lynxprompt/items.json": _, ...files } = tree(folder);
        expect(files).toEqual({ ...Object.fromEntries(Object.entries(before).filter(([path]) => path !== ".lynxprompt/items.json")), [`${A}/SKILL.md`]: head("tidy") });
      }
    });

    it("are taken out again after the project folder got other capitals", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n"))]);
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      const next = join(folder, "../P");
      fs.renameSync(folder, next);
      folder = next;
      await pull(context(), { ...here(), what: [id], to: [A], replace: true });
      put(folder, { [`${A}/SKILL.md`]: head("tidy", "New\n") });
      await push(context(), { ...here(), what: [A], item: id });
      expect((await current(id)).version).toBe(2);
    });

    it.skipIf(windows)("stay when something there cannot be read, before anything is written", async () => {
      const id = await make([file("SKILL.md", head("tidy", "[[NAME]]\n")), file("notes", "n")]);
      await pull(context(), { ...here(), what: [id], to: [A], values: { NAME: "LocalValue" } });
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))], ["notes"]);
      fs.symlinkSync("SKILL.md", join(folder, A, "latest"));
      const before = [get(folder, `${A}/SKILL.md`), get(folder, `${A}/notes`), file_()];
      expect((await refusal(pull(context(), { ...here(), what: [id], replace: true, yes: true }))).line).toContain(`${A}/latest`);
      expect([get(folder, `${A}/SKILL.md`), get(folder, `${A}/notes`), file_()]).toEqual(before);
      fs.rmSync(join(folder, A, "latest"));
      // What goes is named before, and a failure says what was done
      told = [];
      failOnce("items.json");
      const failed = await refusal(pull(context(), { ...here(), what: [id], replace: true, yes: true }));
      expect([told.join("\n").includes(`${A}/notes`), failed.details.done, failed.line.includes("No file was changed")]).toEqual([true, [`${A}/SKILL.md`, `${A}/notes`], false]);
      expect(held()).toEqual([A]);
      await pull(context(), { ...here(), what: [id], replace: true, yes: true });
      expect(held()).toEqual([]);
    });

    it("stay here when a pull writes them while a push talks to the server", async () => {
      const id = await make([file("AGENTS.md", "[[NAME]]\n")], "instructions", { repositoryPath: "" });
      await pull(context(), { ...here(), what: [id] });
      let isFirst = true;
      server.before = async () => {
        if (!isFirst) return false;
        isFirst = false;
        await pull(context(), { ...here(), what: [id], values: { NAME: "LocalValue" } });
        return false;
      };
      const refused = await refusal(push(context(), { ...here(), what: ["AGENTS.md"] }));
      expect([isFirst, get(folder, "AGENTS.md"), refused.code, (await current(id)).version]).toEqual([false, "LocalValue\n", "changed_meanwhile", 1]);
      put(folder, { "AGENTS.md": "LocalValue and more\n" });
      expect((await refusal(push(context(), { ...here(), what: ["AGENTS.md"] }))).code).toBe("filled");
    });

    it("stay here when another project around the file or below it filled them in", async () => {
      const sub_ = join(folder, "sub");
      fs.mkdirSync(join(sub_, ".git"), { recursive: true });
      const id = await make([file("AGENTS.md", "[[NAME]]\n")], "instructions", { repositoryPath: "" });
      for (const [by, to, from, what] of [[sub_, "AGENTS.md", folder, "sub/AGENTS.md"], [folder, "sub/AGENTS.md", sub_, "AGENTS.md"]]) {
        await pull(context(), { cwd: by, what: [id], to: [to], values: { NAME: "LocalValue" } });
        const refused = await refusal(push(context(), { cwd: from, what: [what], yes: true }));
        expect([refused.code, refused.line.includes(join(by, ".lynxprompt")), await rt.db.item.count()]).toEqual(["filled", true, 1]);
        // The command in the message is for the other folder, and takes them out there
        await type(refused.line, m, by);
        const { pushed } = await push(context(), { cwd: from, what: [what], yes: true });
        expect([pushed[0].result, get(sub_, "AGENTS.md")]).toEqual(["created", "[[NAME]]\n"]);
        await rt.db.item.deleteMany({ where: { id: pushed[0].id } });
        for (const at of [folder, sub_]) fs.rmSync(join(at, ".lynxprompt"), { recursive: true, force: true });
        fs.rmSync(join(sub_, "AGENTS.md"));
      }
      // Nobody can read what it names
      put(sub_, { "AGENTS.md": "x", ".lynxprompt/items.json": "{" });
      expect((await refusal(push(context(), { ...here(), what: ["sub/AGENTS.md"], yes: true }))).code).toBe("filled");
      // The files of the home folder are such a project too
      const own = join(m.home, ".claude");
      fs.mkdirSync(join(own, ".git"), { recursive: true });
      await pull(context(), { ...here(), user: true, what: [id], to: ["~/.claude/CLAUDE.md"], values: { NAME: "LocalValue" } });
      expect((await refusal(push(context(), { cwd: own, what: ["CLAUDE.md"], yes: true }))).code).toBe("filled");
      expect(await rt.db.item.count()).toBe(1);
    });

    it("stay at the place of a file that is called like the main one of a skill", async () => {
      const [text, at] = [head("tidy", "[[NAME]]\n"), ".claude/rules/SKILL.md"];
      const id = await make([file("SKILL.md", text)], "instructions");
      await pull(context(), { ...here(), what: [id], to: [at], values: { NAME: "LocalValue" } });
      await save(id, 1, [file("SKILL.md", `${text}More\n`)]);
      expect((await refusal(pull(context(), { ...here(), what: [id] }))).line).toContain(`--to ${at} --vars`);
      put(folder, { [at]: "Mine\n" });
      await type((await push(context(), here())).refused[0].line);
      expect(get(folder, at)).toBe(`${text}More\n`);
    });

    it("stay here when version 4 filled them into a file of a skill", async () => {
      put(folder, { [`${A}/SKILL.md`]: head("tidy"), [`${A}/notes.md`]: "LocalValue\n" });
      const old = { ".lynxprompt/blueprints.yml": YAML.stringify({ version: "1", blueprints: [{ id: "bp_x", file: `${A}/notes.md`, checksum: "x", variables: { NAME: "LocalValue" } }] }) };
      put(folder, old);
      const refused = await refusal(push(context(), { ...here(), what: [A], yes: true }));
      expect([refused.code, refused.line.includes(`${A}/notes.md`), await rt.db.item.count()]).toEqual(["filled", true, 0]);
      // The same for a skill that is linked
      fs.rmSync(join(folder, ".lynxprompt/blueprints.yml"));
      fs.rmSync(join(folder, A, "notes.md"));
      const { pushed: [{ id }] } = await push(context(), { ...here(), what: [A] });
      put(folder, { ...old, [`${A}/notes.md`]: "LocalValue\n" });
      expect((await refusal(push(context(), { ...here(), what: [A], yes: true }))).code).toBe("filled");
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

    // `isOlder`: the server went back to a version that never had the file
    it.each([false, true])("is not the advice of a refusal when it would be refused over such a file (older: %s)", async (isOlder) => {
      const id = await make(skill(file("notes", "1"), file("log", "1")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("log", "2")], ["notes"]);
      if (isOlder) put(folder, { ".lynxprompt/items.json": file_().replace('"version": 1', '"version": 9') });
      put(folder, tree_(A, { notes: "me", log: "me" }));
      const before = tree(folder);
      const lines = [
        (await refusal(push(context(), { ...here(), what: [A], yes: true }))).line, (await refusal(pull(context(), here()))).line,
        ...(isOlder ? (await status(context(), here())).items[0].notes : []),
      ];
      for (const line of lines) {
        expect([line.includes("--replace"), line.includes(`${A}/notes`), line.includes("--keep")], line).toEqual([false, true, true]);
        put(folder, before);
        await type(line);
        expect([get(folder, `${A}/notes`), get(folder, `${A}/log`), tracked()[0].version]).toEqual(["me", "me", 2]);
      }
      // The other way that they name: without the file, the server's files can come
      put(folder, before);
      fs.rmSync(join(folder, A, "notes"));
      const { line } = await refusal(push(context(), { ...here(), what: [A], yes: true }));
      expect(line).toContain("--replace");
      await pull(context(), { ...here(), what: [id], replace: true, yes: true });
      expect([get(folder, `${A}/log`), fs.existsSync(join(folder, A, "notes"))]).toEqual(["2", false]);
    });

    it("names a file that was renamed here before it deletes it", async () => {
      const id = await make(skill(file("log", "1")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      fs.renameSync(join(folder, A, "log"), join(folder, A, "LOG"));
      await save(id, 1, [], ["log"]);
      // Where `log` does not open `LOG`, it is a file of the person, and stays
      const isOne = fs.existsSync(join(folder, A, "log"));
      if (!isOne) {
        await pull(context(), here());
        expect([asked, get(folder, `${A}/LOG`)]).toEqual([[], "1"]);
        return;
      }
      expect((await refusal(pull(context(), here()))).line).toContain(`The new version no longer has ${A}/LOG. It is deleted here.`);
      expect(get(folder, `${A}/LOG`)).toBe("1");
      await pull(context(), { ...here(), yes: true });
      expect([told.some((l) => l.includes(`no longer has ${A}/LOG`)), fs.existsSync(join(folder, A, "LOG"))]).toEqual([true, false]);
    });

    it("after which only one copy is pushed: the push names what stays in the others", async () => {
      const id = await both(file("notes", "1"));
      put(folder, tree_(A, { notes: "me", mine: "me" }));
      await save(id, 1, [], ["notes"]);
      await pull(context(), { ...here(), what: [A], keep: true, yes: true });
      told.length = 0;
      expect((await push(context(), { ...here(), what: [B] })).pushed[0].result).toBe("unchanged");
      expect(told).toEqual([`Only in the other copies, and not in the new version: ${A}/mine, ${A}/notes. They stay there.`]);
      expect([get(folder, `${A}/notes`), get(folder, `${A}/mine`)]).toEqual(["me", "me"]);
      // A file that this push takes away there is no such file
      await push(context(), { ...here(), what: [A] });
      fs.rmSync(join(folder, B, "mine"));
      told.length = 0;
      await push(context(), { ...here(), what: [B], yes: true });
      expect(told.join()).not.toContain("Only in the other copies");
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

    describe("with --keep, brings the two sides together, and the next push undoes nobody's change", () => {
      const [mine_, theirs] = [head("tidy", "Mine\n"), head("tidy", "Theirs\n")];
      const texts = async (id: string) => {
        const next = new Machine(server.url);
        machines.push(next);
        const at = next.project("texts");
        await pull(context(next), { cwd: at, what: [id], to: [A], yes: true });
        return tree(join(at, A));
      };
      const keep = (more: object = {}, on = m, cwd = folder) => pull(context(on), { cwd, what: [A], keep: true, ...more });

      it("for every case of a file, in one skill", async () => {
        // The first word is what happened here, the second what happened on the server
        const files = ["same-changed", "same-gone", "changed-same", "gone-same", "changed-changed", "changed-gone", "gone-changed", "gone-gone", "alike-alike"].map((name) => file(name, "1"));
        const id = await both(...files);
        await save(id, 1, [...["same-changed", "changed-changed", "gone-changed", "same-new", "new-new"].map((name) => file(name, "server")), file("alike-alike", "2")], ["same-gone", "changed-gone", "gone-gone"]);
        const here_ = { "changed-same": "me", "changed-changed": "me", "changed-gone": "me", "alike-alike": "2", "new-new": "me", "new-none": "me" };
        for (const at of [A, B]) {
          put(folder, tree_(at, here_));
          for (const name of ["gone-same", "gone-changed", "gone-gone"]) fs.rmSync(join(folder, at, name));
        }
        const before = tree(folder);
        const refused = await refusal(keep());
        // A file that goes needs a yes, and the command in the message gives it
        expect([refused.code, refused.line.includes(`${A}/same-gone`), tree(folder)]).toEqual(["needs_answer", true, before]);
        const [done] = await type(refused.line) as Awaited<ReturnType<typeof pull>>;
        expect(done).toMatchObject({ result: "kept", version: 2 });
        const at = (...names: string[]) => [A, B].flatMap((folder_) => names.map((name) => `${folder_}/${name}`)).sort();
        expect([[...done.written].sort(), [...done.removed].sort()]).toEqual([at("same-changed", "same-new"), at("same-gone")]);
        const after = { "SKILL.md": head("tidy"), ...here_, "same-changed": "server", "same-new": "server" };
        for (const place of [A, B]) expect(tree(join(folder, place))).toEqual(after);
        const [left, twice] = told.slice(-2);
        for (const name of ["changed-same", "gone-same (deleted)", "new-none"]) expect([left.includes(`${A}/${name}`), twice.includes(`${A}/${name}`)], name).toEqual([true, false]);
        for (const name of ["changed-changed", "changed-gone", "gone-changed", "new-new"]) expect([left.includes(`${A}/${name}`), twice.includes(`${A}/${name}`)], name).toEqual([true, true]);
        for (const name of ["same-", "gone-gone", "alike", "SKILL"]) expect(left + twice, name).not.toContain(`${A}/${name}`);
        // What the person left as it is reaches the server, and nothing else does
        const [pushed] = (await push(context(), { ...here(), what: [A], yes: true })).pushed;
        expect([pushed.version, await texts(id)]).toEqual([3, after]);
        expect([...pushed.sent].sort()).toEqual(["changed-changed", "changed-gone", "changed-same", "new-new", "new-none"]);
        expect([...pushed.deleted].sort()).toEqual(["gone-changed", "gone-same"]);
        expect((await status(context(), here())).clean).toBe(true);
      });

      it("for two people, one file each", async () => {
        const id = await both(file("a.md", "1"), file("b.md", "1"));
        const { next, there } = clone();
        await pull(context(next), { cwd: there, what: [id], to: [A, B] });
        put(there, { [`${A}/a.md`]: "first" });
        await push(context(next), { cwd: there, what: [A], item: id });
        put(folder, { [`${B}/b.md`]: "second" });
        const refused = await refusal(push(context(), { ...here(), what: [B] }));
        expect(refused.line).toContain("--keep");
        const words = /`lynxp pull ([^`]*--keep)`/.exec(refused.line)!;
        const [done] = await type(words[0]) as Awaited<ReturnType<typeof pull>>;
        expect(done).toMatchObject({ result: "kept", written: [`${A}/a.md`, `${B}/a.md`], removed: [] });
        const { pushed } = await push(context(), { ...here(), what: [B] });
        expect([pushed[0].sent, await texts(id)]).toEqual([["b.md"], { "SKILL.md": head("tidy"), "a.md": "first", "b.md": "second" }]);
        expect(get(folder, `${A}/b.md`)).toBe("second");
      });

      it("only after a yes of this machine, and a no leaves the link too", async () => {
        const id = await both(file("a.md", "1"), file("b.md", "1"));
        await save(id, 1, [file("a.md", "2")]);
        put(folder, tree_(A, { "b.md": "me" }));
        const { next, there } = clone();
        const before = tree(there);
        for (const answer of [undefined, false]) {
          answers = answer === undefined ? [] : [answer];
          const refused = await refusal(keep({}, next, there));
          expect([refused.code, tree(there)]).toEqual([answer === undefined ? "needs_answer" : "declined", before]);
          if (answer === undefined) expect(refused.line).toContain(`lynxp pull ${id} --to ${A} --to ${B} --keep`);
        }
        await type(`\`lynxp pull ${id} --to ${A} --to ${B} --keep\``, next, there);
        expect([get(there, `${A}/a.md`), get(there, `${B}/a.md`), get(there, `${A}/b.md`)]).toEqual(["2", "2", "me"]);
        // To take files is no yes to send some
        expect((await refusal(push(context(next), { cwd: there, what: [A] }))).line).toContain("--item");
      });

      it("for files of someone else, only after a yes to that version", async () => {
        const other = await person(rt, { canPublish: true });
        const open = await collection(rt, other.id, { name: "Open" });
        const { id } = await item(other.session, open, writeZip(skill(file("run.sh", "one\n"), file("notes", "1"))));
        await publicNow(rt, open);
        answers = [true];
        await pull(context(), { ...here(), what: [id], to: [A] });
        const { status: code } = await call(other.session, "POST", `/items/${id}/versions`, { meta: { baseVersion: 1, baseCollectionId: open, deleted: [], publicReviewed: true }, archive: writeZip([file("run.sh", "two\n")]) });
        expect(code).toBe(201);
        put(folder, tree_(A, { notes: "me" }));
        const before = tree(folder);
        const refused = await refusal(keep({ yes: true }));
        expect([refused.code, refused.line.includes(`${id}@2 --to ${A}`), refused.line.includes("--allow-commands"), refused.line.includes("--keep"), tree(folder)]).toEqual(["needs_answer", true, true, true, before]);
        answers = [true];
        await keep();
        expect(asked.at(-1)).toContain("someone else");
        expect([get(folder, `${A}/run.sh`), get(folder, `${A}/notes`), tracked()[0].version]).toEqual(["two\n", "me", 2]);
      });

      it("takes nothing from a server that went back, and names what the push replaces", async () => {
        const id = await both(file("notes", "old"), file("more", "1"));
        // Here lies version 10, which the server lost
        const now = JSON.parse(file_());
        now.items[0].version = 10;
        now.items[0].files.find((f: { path: string }) => f.path === "notes").sha256 = createHash("sha256").update("new").digest("hex");
        put(folder, { ".lynxprompt/items.json": JSON.stringify(now), ...tree_(A, { notes: "new" }), ...tree_(B, { notes: "new" }) });
        const before = tree(join(folder, A));
        expect((await keep())[0]).toMatchObject({ result: "kept", version: 1, written: [], removed: [] });
        expect([tree(join(folder, A)), told.at(-1)!.includes(`${A}/notes`), told.at(-1)!.includes("more")]).toEqual([before, true, false]);
        await push(context(), { ...here(), what: [A] });
        expect(await texts(id)).toMatchObject({ notes: "new", more: "1" });
      });

      it("writes nothing next to values, over a file in the way, through a link, or when the disk is full", async () => {
        const id = await both(file("a.md", "1"), file("b.md", "1"));
        await save(id, 1, [file("a.md", "2"), file("c/d", "2")]);
        put(folder, { ...tree_(A, { "b.md": "me" }), ...tree_(B, { c: "mine" }) });
        const same = async (code: string, more: object = {}) => {
          const before = tree(folder);
          expect((await refusal(keep(more))).code).toBe(code);
          expect(tree(folder)).toEqual(before);
        };
        await same("conflict");
        fs.rmSync(join(folder, B, "c"));
        const plain_ = file_();
        put(folder, { ".lynxprompt/items.json": JSON.stringify({ ...JSON.parse(plain_), items: [{ ...tracked()[0], filled: [B] }] }) });
        await same("filled");
        put(folder, { ".lynxprompt/items.json": plain_ });
        if (!windows) {
          const outside = join(folder, "outside");
          fs.mkdirSync(outside);
          fs.symlinkSync(outside, join(folder, B, "c"));
          expect((await refusal(keep())).code).not.toBe("needs_answer");
          expect([fs.readdirSync(outside), get(folder, `${A}/a.md`), file_()]).toEqual([[], "1", plain_]);
          fs.unlinkSync(join(folder, B, "c"));
          fs.rmdirSync(outside);
        }
        // The link moves last, so the same command goes on
        failOnce(`${B}/a.md`);
        await refusal(keep());
        expect(tracked()[0].version).toBe(1);
        await keep();
        expect([tracked()[0].version, get(folder, `${B}/a.md`), get(folder, `${A}/b.md`)]).toEqual([2, "2", "me"]);
      });

      it("says what to do when the skill got another name, and when nothing is here to keep", async () => {
        const id = await both(file("notes", "1"));
        put(folder, tree_(A, { notes: "me" }));
        await save(id, 1, [file("SKILL.md", head("tidy2"))]);
        const refused = await refusal(keep());
        expect([refused.code, refused.line.includes("--to .agents/skills/tidy2"), tracked()[0].version]).toEqual(["no_place", true, 1]);
        // With an own SKILL.md, the name from here stays
        put(folder, { ...tree_(A, { "SKILL.md": mine_ }), ...tree_(B, { "SKILL.md": mine_ }) });
        expect((await keep())[0]).toMatchObject({ result: "kept", version: 2, written: [] });
        await save(id, 2, [file("SKILL.md", theirs)]);
        for (const at of [A, B]) fs.rmSync(join(folder, at), { recursive: true });
        const gone = await refusal(keep());
        expect([gone.code, tracked()[0].version]).toEqual(["missing", 2]);
        await type(gone.line);
        expect([get(folder, `${A}/SKILL.md`), get(folder, `${B}/SKILL.md`)]).toEqual([theirs, theirs]);
        // Both at once: the command names the folder that fits the new name
        await save(id, 3, [file("SKILL.md", head("tidy3"))]);
        for (const at of [A, B]) fs.rmSync(join(folder, at), { recursive: true });
        await type((await refusal(keep())).line);
        expect([get(folder, ".agents/skills/tidy3/SKILL.md"), fs.existsSync(join(folder, A))]).toEqual([head("tidy3"), false]);
      });

      it("says how to get the files back from a server that went back", async () => {
        await both(file("notes", "1"));
        put(folder, { ".lynxprompt/items.json": file_().replace('"version": 1', '"version": 9') });
        for (const at of [A, B]) fs.rmSync(join(folder, at), { recursive: true });
        const before = file_();
        const gone = await refusal(keep());
        expect(gone.code).toBe("missing");
        // A push says that the server went back. The last command that it names works here
        const { line } = await refusal(push(context(), { ...here(), what: [A] }));
        for (const text of [gone.line, line.slice(line.lastIndexOf("`lynxp pull"))]) {
          await type(text);
          expect([get(folder, `${A}/notes`), get(folder, `${B}/notes`), tracked()[0].version]).toEqual(["1", "1", 1]);
          for (const at of [A, B]) fs.rmSync(join(folder, at), { recursive: true });
          put(folder, { ".lynxprompt/items.json": before });
        }
      });

      describe("refuses names that differ only in capitals, and says what works", () => {
        const [log, LOG, Log] = [`${A}/log`, `${A}/LOG`, `${A}/Log`];
        /** One copy at A, version 1. */
        const one = async (...more: FileContent[]) => {
          const id = await make(skill(...more));
          await pull(context(), { ...here(), what: [id], to: [A] });
          return id;
        };
        const rename = (from: string, to: string) => fs.renameSync(join(folder, from), join(folder, to));
        const refused = async (names: object[], at: object = {}) => {
          const before = tree(folder);
          const no = await refusal(keep({ yes: true, ...at }));
          expect([no.code, no.details.names]).toEqual(["names_differ", names]);
          for (const name of names.flatMap((n) => Object.values(n).flat()).filter(Boolean)) expect(no.line).toContain(name);
          expect([tree(folder), asked]).toEqual([before, []]);
          return no;
        };
        /** Does what the message says when a name differs on the server: puts the folder away, pulls, copies back what `changes` names, and pushes. */
        const startOver = async (no: Problem, changes: Record<string, string>, more: object = {}) => {
          const old = tree(join(folder, A));
          rename(A, "away");
          const [, again] = /Then run (`[^`]*`)/.exec(no.line)!;
          await type(again);
          put(folder, tree_(A, Object.fromEntries(Object.entries(changes).map(([from, to]) => [to, old[from]]))));
          return push(context(), { ...here(), what: [A], ...more });
        };

        it("when only this folder has another spelling", async () => {
          const id = await one(file("log", "1"), file("notes", "1"));
          rename(log, LOG);
          await save(id, 1, [file("log", "2"), file("notes", "2")]);
          const no = await refused([{ linked: log, server: log, here: [LOG] }]);
          expect(no.line).toContain(`${log} in the link and on the server, ${LOG} here`);
          expect(no.line).toContain("Only the names here are different.");
          rename(LOG, log);
          expect((await keep())[0]).toMatchObject({ result: "updated", version: 2 });
          rename(log, LOG);
          await push(context(), { ...here(), what: [A] });
          expect(await texts(id)).toEqual({ "SKILL.md": head("tidy"), LOG: "2", notes: "2" });
        });

        it("when the server no longer has the file that was renamed here", async () => {
          const id = await one(file("log", "1"));
          rename(log, LOG);
          await save(id, 1, [], ["log"]);
          const no = await refused([{ linked: log, server: null, here: [LOG] }]);
          await startOver(no, { LOG: "LOG" });
          expect(await texts(id)).toEqual({ "SKILL.md": head("tidy"), LOG: "1" });
        });

        it("when the server renamed a file, and this folder changed it, renamed it too, or did neither", async () => {
          for (const [name, text] of [["log", "me"], ["Log", "1"], ["log", "1"], ["LOG", "me"]]) {
            const id = await one(file("log", "1"), file("notes", "1"));
            rename(log, `${A}/${name}`);
            put(folder, tree_(A, { [name]: text, notes: "me" }));
            await save(id, 1, [file("Log", "2")], ["log"]);
            const no = await refused([{ linked: log, server: Log, here: [`${A}/${name}`] }]);
            await startOver(no, { notes: "notes", ...(text === "me" && { [name]: "Log" }) });
            expect(await texts(id), name).toEqual({ "SKILL.md": head("tidy"), Log: text === "me" ? "me" : "2", notes: "me" });
            fs.rmSync(folder, { recursive: true });
            fs.mkdirSync(folder);
          }
        });

        it("when both sides added a file", async () => {
          const id = await one();
          put(folder, tree_(A, { LOG: "me" }));
          await save(id, 1, [file("log", "2")]);
          await refused([{ linked: null, server: log, here: [LOG] }]);
          rename(LOG, log);
          expect((await keep())[0]).toMatchObject({ result: "kept", written: [] });
          expect(told.at(-1)).toContain(`Changed on the server too: ${log}.`);
          await push(context(), { ...here(), what: [A] });
          expect(await texts(id)).toEqual({ "SKILL.md": head("tidy"), log: "me" });
        });

        it("when a folder was renamed on the server, or here", async () => {
          const id = await one(file("docs/a", "1"), file("docs/b", "1"));
          put(folder, tree_(A, { "docs/a": "me" }));
          await save(id, 1, [file("Docs/a", "1"), file("Docs/b", "2")], ["docs/a", "docs/b"]);
          const no = await refused([{ linked: `${A}/docs`, server: `${A}/Docs`, here: [`${A}/docs`] }]);
          await startOver(no, { "docs/a": "Docs/a" });
          expect(await texts(id)).toEqual({ "SKILL.md": head("tidy"), "Docs/a": "me", "Docs/b": "2" });
          rename(`${A}/Docs`, `${A}/docs`);
          await save(id, 3, [file("Docs/c", "4")]);
          await refused([{ linked: `${A}/Docs`, server: `${A}/Docs`, here: [`${A}/docs`] }]);
          rename(`${A}/docs`, `${A}/Docs`);
          expect((await keep())[0]).toMatchObject({ result: "updated", written: [`${A}/Docs/c`] });
        });

        it("in one of several copies, in the place itself, and in an empty folder", async () => {
          const id = await both(file("log", "1"));
          await save(id, 1, [file("log", "2"), file("docs/a", "2")]);
          rename(`${B}/log`, `${B}/LOG`);
          await refused([{ linked: `${B}/log`, server: `${B}/log`, here: [`${B}/LOG`] }]);
          rename(`${B}/LOG`, `${B}/log`);
          fs.mkdirSync(join(folder, A, "Docs"));
          await refused([{ linked: null, server: `${A}/docs`, here: [`${A}/Docs`] }]);
          fs.rmdirSync(join(folder, A, "Docs"));
          rename(A, `${A}-`);
          rename(`${A}-`, ".agents/skills/Tidy");
          await refused([{ linked: A, server: A, here: [".agents/skills/Tidy"] }], { what: [id] });
          rename(".agents/skills/Tidy", `${A}-`);
          rename(`${A}-`, A);
          expect((await keep())[0]).toMatchObject({ result: "updated", version: 2 });
        });

        it("when this folder has the place itself twice", async (test) => {
          const id = await one(file("log", "1"));
          const Tidy = ".agents/skills/Tidy";
          put(folder, { [`${Tidy}/log`]: "me" });
          // One folder on the disks of macOS and Windows
          if (get(folder, log) === "me") return test.skip();
          await save(id, 1, [file("log", "2")]);
          await refused([{ linked: A, server: A, here: [Tidy, A] }]);
          fs.rmSync(join(folder, Tidy), { recursive: true });
          expect((await keep())[0]).toMatchObject({ result: "updated", version: 2 });
          // The same for a single file
          const text = await make([file("AGENTS.md", "1")], "instructions", { repositoryPath: "" });
          await pull(context(), { ...here(), what: [text], to: ["AGENTS.md"] });
          put(folder, { "agents.md": "me" });
          await save(text, 1, [file("AGENTS.md", "2")]);
          await refused([{ linked: "AGENTS.md", server: "AGENTS.md", here: ["AGENTS.md", "agents.md"] }], { what: ["AGENTS.md"] });
        });

        it("from a server that went back, without losing what only is here", async () => {
          const id = await one(file("log", "1"), file("notes", "1"));
          const now = JSON.parse(file_());
          now.items[0].version = 9;
          now.items[0].files.find((f: { path: string }) => f.path === "log").path = "Log";
          now.items[0].files.sort((a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1));
          rename(log, Log);
          put(folder, { ".lynxprompt/items.json": JSON.stringify(now), ...tree_(A, { notes: "9" }) });
          const no = await refused([{ linked: Log, server: log, here: [Log] }]);
          await startOver(no, { notes: "notes", Log: "log" });
          expect(await texts(id)).toEqual({ "SKILL.md": head("tidy"), log: "1", notes: "9" });
        });

        it("when this folder has both", async (test) => {
          const id = await one(file("log", "1"));
          put(folder, tree_(A, { LOG: "me" }));
          // One file on the disks of macOS and Windows
          if (get(folder, log) === "me") return test.skip();
          await save(id, 1, [file("log", "2")]);
          const no = await refused([{ linked: log, server: log, here: [LOG, log] }]);
          await startOver(no, { LOG: "log" });
          expect(await texts(id)).toEqual({ "SKILL.md": head("tidy"), log: "me" });
        });
      });

      it("removes nothing outside the places of the kind, whatever the tracking file says", async () => {
        const id = await make(skill(file("notes", "1")));
        await pull(context(), { ...here(), what: [id], to: [A] });
        fs.mkdirSync(join(folder, "docs"));
        fs.renameSync(join(folder, A), join(folder, "docs/tidy"));
        put(folder, { ".lynxprompt/items.json": file_().replaceAll(A, "docs/tidy") });
        await save(id, 1, [], ["notes"]);
        const before = tree(folder);
        answers = [true];
        const refused = await refusal(keep({ what: ["docs/tidy"], yes: true }));
        expect([refused.code, asked, tree(folder)]).toEqual(["no_place", [], before]);
      });

      it("for a file that became a folder, and a folder that became a file", async () => {
        const id = await both(file("one", "1"), file("two/x", "1"), file("notes", "1"));
        await save(id, 1, [file("one/x", "2"), file("two", "2")], ["one", "two/x"]);
        put(folder, { ...tree_(A, { notes: "me" }), ...tree_(B, { notes: "me" }) });
        await keep({ yes: true });
        const after = { "SKILL.md": head("tidy"), "one/x": "2", two: "2", notes: "me" };
        for (const at of [A, B]) expect(tree(join(folder, at))).toEqual(after);
        await push(context(), { ...here(), what: [A] });
        expect(await texts(id)).toEqual(after);
      });

      it("for each copy by itself, and never fills up one that is gone", async () => {
        const id = await both(file("a.md", "1"), file("b.md", "1"));
        await save(id, 1, [file("a.md", "2"), file("b.md", "2")]);
        put(folder, tree_(A, { "b.md": "me" }));
        expect((await keep())[0]).toMatchObject({ result: "kept", written: [`${A}/a.md`, `${B}/a.md`, `${B}/b.md`] });
        await save(id, 2, [file("a.md", "3")]);
        fs.rmSync(join(folder, B), { recursive: true });
        // Something else at the place of a copy is not read as a folder
        put(folder, { [B]: "a file" });
        expect((await keep())[0]).toMatchObject({ result: "kept", version: 3, written: [`${A}/a.md`] });
        expect([get(folder, B), get(folder, `${A}/a.md`), get(folder, `${A}/b.md`)]).toEqual(["a file", "3", "me"]);
      });

      it.skipIf(windows)("for an execute permission", async () => {
        const id = await both(file("theirs", "1"), file("mine", "1"));
        await save(id, 1, [file("theirs", "1", true)]);
        for (const at of [A, B]) fs.chmodSync(join(folder, at, "mine"), 0o755);
        await keep({ yes: true });
        const bits = () => [A, B].flatMap((at) => ["theirs", "mine"].map((name) => (fs.statSync(join(folder, at, name)).mode & 0o100) !== 0));
        expect(bits()).toEqual([true, true, true, true]);
        await push(context(), { ...here(), what: [A] });
        expect((await current(id)).manifest.files.filter((f: { executable: boolean }) => f.executable).map((f: { path: string }) => f.path).sort()).toEqual(["mine", "theirs"]);
      });
    });

    it("names every file that goes, however many there are", async () => {
      const gone = Array.from({ length: 30 }, (_, i) => `del${i + 10}`);
      const id = await make(skill(...gone.map((path) => file(path, path))));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("SKILL.md", head("tidy", "Two\n"))], gone);
      answers = [true];
      await pull(context(), here());
      for (const path of gone) expect(asked[0]).toContain(`${A}/${path}`);
    });

    it("remembers no agreement to files of others when it wrote none", async () => {
      const other = await person(rt, { canPublish: true });
      const open = await collection(rt, other.id, { name: "Open" });
      const files = [file("SKILL.md", head("tidy")), file("run.sh", "echo\n", true)];
      const { id } = await item(other.session, open, writeZip(files));
      await publicNow(rt, open);
      put(folder, tree_(A, { "SKILL.md": head("tidy"), "run.sh": "echo\n" }));
      if (!windows) fs.chmodSync(join(folder, A, "run.sh"), 0o755);
      expect((await pull(context(), { ...here(), what: [id], to: [A] }))[0]).toMatchObject({ result: "installed", written: [] });
      fs.rmSync(join(folder, A), { recursive: true });
      const refused = await refusal(pull(context(), here()));
      expect([refused.code, refused.line.includes("--allow-commands"), fs.existsSync(join(folder, A))]).toEqual(["needs_answer", true, false]);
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

    it.skipIf(windows)("names each change of an execute permission before it writes, also when it asks nothing", async () => {
      const id = await make(skill(file("bin", "x\n", true)));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("bin", "x\n")]);
      let before = "";
      disk.before = (path) => { if (path.endsWith("bin")) before ||= told.join("\n"); };
      await pull(context(), { ...here(), what: [id] });
      expect([asked, before.includes(`${A}/bin`), fs.statSync(join(folder, A, "bin")).mode & 0o111]).toEqual([[], true, 0]);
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
      // Nobody knows who made this one
      const left = `${A}/notes/.lynxp-0123456789abcdef.tmp`;
      put(folder, { [left]: "mine" });
      const { line: text_ } = await refusal(pull(context(), { ...here(), yes: true, replace: true }));
      expect([text_.includes(left), text_.includes("Look at it before you delete it"), get(folder, left)]).toEqual([true, true, "mine"]);
      fs.rmSync(join(folder, left));
      // As after a stop in the middle
      fs.rmSync(join(folder, A, "notes/a"));
      await pull(context(), { ...here(), yes: true });
      expect(tree(join(folder, A))).toEqual({ "SKILL.md": head("tidy"), notes: "2" });
      expect((await status(context(), here())).clean).toBe(true);
    });
  });

  describe("a name that differs only in capitals", () => {
    /** Whether the disk tells capitals apart. */
    const isExact = () => !fs.existsSync(join(folder, A.toUpperCase()));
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
    it("of a folder follows too, when all its files are others", async () => {
      const id = await make(skill(file("Docs/a", "a")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      await save(id, 1, [file("docs/b", "b")], ["Docs/a"]);
      await pull(context(), { ...here(), yes: true });
      expect(names()).toEqual(["SKILL.md", "docs", "docs/b"]);
      expect((await status(context(), here())).clean).toBe(true);
      if (isExact()) return;
      // Given another name here: --replace takes the one of the server
      fs.renameSync(join(folder, A, "docs"), join(folder, A, "DOCS"));
      await pull(context(), { ...here(), what: [A], replace: true });
      expect(names()).toEqual(["SKILL.md", "docs", "docs/b"]);
      expect((await status(context(), here())).clean).toBe(true);
    });
    it("comes back in the other copy with a push", async () => {
      await both(file("log.txt", "1"));
      if (isExact()) return;
      fs.renameSync(join(folder, B, "log.txt"), join(folder, B, "Log.txt"));
      put(folder, { [`${A}/log.txt`]: "2" });
      await push(context(), { ...here(), what: [A], yes: true });
      expect([names(B), get(folder, `${B}/log.txt`)]).toEqual([["SKILL.md", "log.txt"], "2"]);
      expect((await status(context(), here())).clean).toBe(true);
    });
    it("is finished by the next pull when the first one stopped in the middle", async () => {
      const id = await make(skill(file("log.txt", "old"), file("Docs/a", "old")));
      await pull(context(), { ...here(), what: [id], to: [A] });
      if (isExact()) return;
      await save(id, 1, [file("Log.txt", "new"), file("docs/A", "new")], ["log.txt", "Docs/a"]);
      for (const stop of [2, 3, 4, 5]) {
        const next = m.project(`at${stop}`);
        fs.cpSync(folder, next, { recursive: true });
        let left = stop;
        disk.before = (path) => { if (path.includes("tidy") && --left === 0) { disk.before = null; throw Object.assign(new Error("full"), { code: "ENOSPC" }); } };
        const refused = await refusal(pull(context(), { cwd: next, yes: true, what: [id], to: [A] }));
        expect([refused.code, refused.line.includes("Nothing was changed")], `stop ${stop}`).toEqual(["not_written", false]);
        await pull(context(), { cwd: next, yes: true, what: [id], to: [A] });
        expect(tree(join(next, A)), `stop ${stop}`).toEqual({ "Log.txt": "new", "SKILL.md": head("tidy"), "docs/A": "new" });
        expect((await status(context(), { cwd: next })).clean).toBe(true);
      }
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

    it("says how to link an item that is saved already", async () => {
      put(folder, { "AGENTS.md": "a" });
      failOnce("items.json");
      const refused = await refusal(push(context(), { ...here(), what: ["AGENTS.md"], yes: true }));
      const { id } = refused.details.saved as { id: string };
      expect(refused.line).toContain(`lynxp push AGENTS.md --item ${id}`);
      expect((await push(context(), { ...here(), what: ["AGENTS.md"], item: id })).pushed[0]).toMatchObject({ id, version: 1, sent: [] });
      expect([await rt.db.item.count(), tracked()[0].id]).toEqual([1, id]);
    });

    it.skipIf(windows)("counts what was done when the person stopped it", async () => {
      put(folder, { "AGENTS.md": "a", "CLAUDE.md": "b" });
      for (const what of [["AGENTS.md", "CLAUDE.md"], ["GEMINI.md"]]) {
        put(folder, { "GEMINI.md": "c" });
        let left = what.length;
        disk.after = (path) => { if (path.endsWith("items.json") && --left === 0) process.kill(process.pid, "SIGINT"); };
        const stopped = await refusal(push(context(), { ...here(), what }));
        disk.after = null;
        expect(stopped).toBeInstanceOf(PushStopped);
        expect(stopped).toMatchObject({ code: "stopped", pushed: what.map((target) => ({ targets: [target], result: "created" })) });
        expect(stopped.line).not.toMatch(/: \./);
      }
      expect(tracked()).toHaveLength(3);
      // Its approval counts as well
      put(folder, { "CLAUDE.md": "b2" });
      expect((await push(context(), { ...here(), what: ["CLAUDE.md"] })).pushed[0].version).toBe(2);
    });

    it("says for which place the server refused something", async () => {
      put(folder, { "AGENTS.md": "a", "CLAUDE.md": "b", "GEMINI.md": "c" });
      let posts = 0;
      server.before = (request, response) => {
        if (request.method !== "POST" || ++posts < 2) return false;
        request.resume();
        const [status_, error] = posts === 2 ? [413, "limit_exceeded"] : [422, "kind_refused"];
        response.writeHead(status_, { "content-type": "application/json" }).end(JSON.stringify({ error, message: "No.", details: { rule: "x" } }));
        return true;
      };
      const { pushed, refused } = await push(context(), { ...here(), what: ["AGENTS.md", "CLAUDE.md", "GEMINI.md"], yes: true });
      expect(pushed).toHaveLength(1);
      expect(refused.map((r) => [r.code, r.details, r.line.split(":")[0]])).toEqual([["limit_exceeded", { rule: "x", target: "CLAUDE.md" }, "CLAUDE.md"], ["kind_refused", { rule: "x", target: "GEMINI.md" }, "GEMINI.md"]]);
    });

    it("says that nobody knows when the answer to a save got lost", async () => {
      const id = await make([file("AGENTS.md", "a")], "instructions", { repositoryPath: "" });
      await pull(context(), { ...here(), what: [id] });
      put(folder, { "AGENTS.md": "b" });
      let posts = 0;
      const busy: Served["before"] = (_, response) => { response.writeHead(429, { "retry-after": "91" }).end(); return true; };
      // The save arrives, its answer does not, and then the server takes nothing more
      server.after = (request) => request.method === "POST" && ++posts === 1;
      let isDown = true;
      server.before = (request, response) => (posts > 0 && (isDown || request.method === "POST") ? (request.resume(), busy(request, response)) : false);
      const refused = await refusal(push(context(), { ...here(), what: ["AGENTS.md"] }));
      expect([refused.code, refused.details.unknown, refused.line.includes("nobody knows"), refused.line.includes(id)]).toEqual(["network", true, true, true]);
      expect([tracked()[0].version, (await current(id)).version]).toEqual([1, 2]);
      // The same push finds it
      isDown = false;
      expect((await push(context(), { ...here(), what: ["AGENTS.md"] })).pushed[0]).toMatchObject({ version: 2, sent: [] });

      // When the item can be read, it goes on as saved
      put(folder, { "AGENTS.md": "c" });
      posts = 0;
      expect((await push(context(), { ...here(), what: ["AGENTS.md"] })).pushed[0]).toMatchObject({ version: 3, result: "saved", sent: ["AGENTS.md"] });
      expect(tracked()[0].version).toBe(3);
    });

    it("says that nobody knows when the answer to a new item got lost", async () => {
      put(folder, { "AGENTS.md": "a" });
      const again = () => refusal(push(context(), { ...here(), what: ["AGENTS.md"] }));
      const isPost = (request: { method?: string }) => request.method === "POST";
      const saved = () => rt.db.item.count();
      const told = (p: Awaited<ReturnType<typeof again>>) => [p.code, p.details.unknown === true, p.line.includes("Nobody knows whether the item was saved"), p.line.includes("--item")];

      // The server is ready to answer, but not for this: nothing was saved
      server.before = (request, response) => isPost(request) && (request.resume(), response.writeHead(503, { "content-type": "application/json" }).end('{"error":"unavailable","message":"Not ready."}'), true);
      expect(told(await again())).toEqual(["unavailable", false, false, false]);
      expect(await saved()).toBe(0);

      // The page of a proxy that gave up waiting, while the server saved
      server.before = (request, response) => {
        const write = response.writeHead.bind(response);
        if (isPost(request)) response.writeHead = (() => write(504, { "content-type": "text/html" })) as never;
        return false;
      };
      expect(told(await again())).toEqual(["unavailable", true, true, true]);
      expect(await saved()).toBe(1);

      await rt.db.item.deleteMany();
      server.before = null;
      server.after = isPost;
      expect(told(await again())).toEqual(["network", true, true, true]);
      expect(await saved()).toBe(1);
    });

    it("tells what it saved when the network fails after that", async () => {
      put(folder, { "GEMINI.md": "a", "CLAUDE.md": "b" });
      let posts = 0;
      server.before = (request) => { if (request.method !== "POST" || ++posts < 2) return false; request.socket.destroy(); return true; };
      const stopped = await refusal(push(context(), { ...here(), what: ["GEMINI.md", "CLAUDE.md"] }));
      expect(stopped).toMatchObject({ code: "network", at: "CLAUDE.md", pushed: [{ targets: ["GEMINI.md"] }], refused: [] });
    });
  });

  describe("a status, when the server changes while it runs", () => {
    /** Runs right before the second time that the item is read. */
    const between = (id: string, work: () => Promise<unknown>) => {
      let reads = 0;
      server.before = async (request) => {
        if (request.url!.endsWith(`/items/${id}`) && ++reads === 2) await work();
        return false;
      };
    };
    const wentBack = async () => {
      const id = await both(file("notes", "1"));
      put(folder, { ".lynxprompt/items.json": file_().replace('"version": 1', '"version": 9') });
      return id;
    };

    it("says that an item is gone, and goes on", async () => {
      const id = await wentBack();
      between(id, () => rt.db.item.deleteMany());
      expect((await status(context(), here())).items[0]).toMatchObject({ server: "gone", currentVersion: null, notes: [] });
    });

    it("tells one version, and compares with the files of that one", async () => {
      const id = await wentBack();
      put(folder, tree_(A, { notes: "me" }));
      // Only version 2 has no such file
      between(id, () => save(id, 1, [], ["notes"]));
      const [now] = (await status(context(), here())).items;
      expect([now.server, now.currentVersion, now.notes[0].includes("to version 2"), now.notes[0].includes(`first delete ${A}/notes`)]).toEqual(["older", 2, true, true]);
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
    });
  });

  describe("the lock of a folder", () => {
    it("is not held during a question or a request", async () => {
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
  });
});

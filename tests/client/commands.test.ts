// @vitest-environment node
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import YAML from "yaml";
import { LIMITS, writeZip, type FileContent } from "../../packages/core/src";
import { check, diff, login, logout, Problem, pull, push, Settings, status, type Context } from "../../packages/client/src";
import { oldChecksum } from "../../packages/client/src/old";
import { handle } from "@/server/api/handler";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "../server/databases";
import { call, collection, endWorld, file, person, publicNow, token, world, type As, type Person } from "../server/world";
import { get, Machine, put, serve, tree, type Served } from "./serve";

// The commands with a person who answers, against the real server.

const head = (name: string, more = "") => `---\nname: ${name}\ndescription: Does a thing.\n---\nSteps.\n${more}`;
const place = ".agents/skills/tidy";

describe.skipIf(!base)("the commands of the shared client", () => {
  let rt: Runtime, server: Served, me: Person, other: Person, mine: As, m: Machine, folder: string;
  let answers: (boolean | null)[], asked: string[], told: string[];

  /** This person on this machine, or on another one with settings of its own. */
  const context = (access: As | null = mine, on = m): Context => ({
    settings: new Settings({ ...on.env, ...(access?.bearer && { LYNXPROMPT_TOKEN: access.bearer }) }), userAgent: "test",
    ui: {
      ask: async (question, about) => { asked.push([...about, question].join("\n")); return answers.length ? answers.shift()! : null; },
      tell: (text) => { told.push(text); },
    },
  });
  const here = () => ({ cwd: folder });
  const refusal = async (work: Promise<unknown>): Promise<Problem> => {
    try {
      await work;
    } catch (error) {
      if (error instanceof Problem) return error;
      throw error;
    }
    throw new Error("It was not refused");
  };
  const tracked = () => JSON.parse(get(folder, ".lynxprompt/items.json")).items;
  const make = (files: FileContent[], kind = "skill", owner = me, collectionId = owner.personal, more = {}) =>
    call(owner.session, "POST", "/items", { meta: { collectionId, kind, ...more }, archive: writeZip(files) }).then((a) => { if (a.status !== 201) throw new Error(JSON.stringify(a.body)); return a.body as { id: string; version: number }; });
  const save = (owner: Person, id: string, baseVersion: number, files: FileContent[], deleted: string[] = [], collectionId = owner.personal) =>
    call(owner.session, "POST", `/items/${id}/versions`, { meta: { baseVersion, baseCollectionId: collectionId, deleted }, ...(files.length && { archive: writeZip(files) }) }).then((a) => { if (a.status !== 201) throw new Error(JSON.stringify(a.body)); });
  const current = async (id: string) => (await call(me.session, "GET", `/items/${id}`)).body;

  beforeAll(async () => {
    rt = await world("commands");
    server = await serve();
    [me, other] = [await person(rt), await person(rt)];
    mine = await token(rt, me.id, "write");
    await rt.db.user.update({ where: { id: other.id }, data: { canPublish: true } });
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
    folder = m.project("p");
  });
  afterEach(() => {
    server.before = server.after = null;
    m.remove();
  });

  describe("a link that came with a repository", () => {
    it("is asked about once for receiving, and once more for sending", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      const [items, files] = [get(folder, ".lynxprompt/items.json"), tree(join(folder, ".agents"))];
      await save(me, id, 1, [file("SKILL.md", head("tidy", "Two\n"))]);

      // The same folder on a new machine
      const second = new Machine(server.url);
      const cloned = second.project("clone");
      put(cloned, { ".lynxprompt/items.json": items, ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`.agents/${k}`, v])) });
      const there = () => context(mine, second);
      try {
        const refused = await refusal(pull(there(), { cwd: cloned }));
        expect([refused.code, refused.line.includes(`lynxp pull ${id} --to ${place}`)]).toEqual(["needs_answer", true]);
        answers = [false];
        expect((await refusal(pull(there(), { cwd: cloned }))).code).toBe("declined");
        expect(get(cloned, `${place}/SKILL.md`)).toBe(head("tidy"));
        answers = [true];
        await pull(there(), { cwd: cloned });
        expect(asked.at(-1)).toContain("You have not allowed writes to");
        expect(get(cloned, `${place}/SKILL.md`)).toBe(head("tidy", "Two\n"));

        // Not asked again to receive, but asked to send
        await save(me, id, 2, [file("SKILL.md", head("tidy", "Three\n"))]);
        asked = [];
        await pull(there(), { cwd: cloned });
        expect(asked).toEqual([]);
        put(cloned, { [`${place}/SKILL.md`]: head("tidy", "Four\n") });
        expect((await push(there(), { cwd: cloned })).refused.map((p) => p.code)).toEqual(["needs_answer"]);
        expect((await push(there(), { cwd: cloned, yes: true })).refused.map((p) => p.code)).toEqual(["needs_answer"]);
        expect((await current(id)).version).toBe(3);
        answers = [true];
        expect((await push(there(), { cwd: cloned })).pushed[0].version).toBe(4);
        put(cloned, { [`${place}/SKILL.md`]: head("tidy", "Five\n") });
        expect((await push(there(), { cwd: cloned })).pushed[0].version).toBe(5);
      } finally {
        second.remove();
      }
    });

    it("does not take a yes for sending as one for receiving", async () => {
      const { id } = await make([file("AGENTS.md", "One\n")], "instructions");
      await pull(context(), { ...here(), what: [id], to: ["AGENTS.md"] });
      const second = new Machine(server.url);
      try {
        const cloned = second.project("clone");
        put(cloned, { ".lynxprompt/items.json": get(folder, ".lynxprompt/items.json"), "AGENTS.md": "Two\n" });
        answers = [true];
        expect((await push(context(mine, second), { cwd: cloned })).pushed[0].version).toBe(2);
        await save(me, id, 2, [file("AGENTS.md", "Three\n")]);
        expect((await refusal(pull(context(mine, second), { cwd: cloned }))).line).toContain("You have not allowed writes to AGENTS.md on this machine yet.");
        expect(get(cloned, "AGENTS.md")).toBe("Two\n");
      } finally {
        second.remove();
      }
    });

    it("cannot change the kind of an item", async () => {
      const { id } = await make([file("reviewer.md", "One\n")], "instructions", me, me.personal, { repositoryPath: ".claude/commands" });
      await pull(context(), { ...here(), what: [id] });
      const items = get(folder, ".lynxprompt/items.json");
      put(folder, { ".lynxprompt/items.json": items.replace('"instructions"', '"agent"').replaceAll(".claude/commands", ".claude/agents") });
      await save(me, id, 1, [file("reviewer.md", "Two\n")]);
      expect((await refusal(pull(context(), { ...here(), what: [".claude/agents/reviewer.md"] }))).line).toContain("is of the kind instructions");
      expect(tree(join(folder, ".claude"))).toEqual({ "commands/reviewer.md": "One\n" });
    });

    it("counts without a terminal when the command names the item and the place", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      fs.rmSync(join(folder, ".agents"), { recursive: true });
      const fresh = { ...context(), settings: new Settings({ ...m.env, LYNXPROMPT_TOKEN: mine.bearer, LYNXPROMPT_CONFIG_DIR: join(m.base, "ci") }) };
      expect((await refusal(pull(fresh, here()))).code).toBe("needs_answer");
      expect((await refusal(pull(fresh, { ...here(), what: [id] }))).code).toBe("needs_answer");
      expect((await pull(fresh, { ...here(), what: [id], to: [place] }))[0].written).toEqual([`${place}/SKILL.md`]);
    });

    it("cannot send a token to another server, or write to another place", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      const good = get(folder, ".lynxprompt/items.json");
      const before = server.seen.length;
      for (const [text, code] of [
        [good.replace(server.url, "https://lynxprompt.example"), "tracking"], [good.replace('"format": 2', '"format": 3'), "tracking"], [`<<<<<<< a\n${good}`, "tracking"], ["", "tracking"],
        [good.replace(place, "../outside"), "tracking"], [good.replace(place, ".git/hooks"), "tracking"], [good.replace(`"id": "${id}"`, '"id": "../me"'), "tracking"],
      ]) {
        put(folder, { ".lynxprompt/items.json": text });
        for (const run of [pull, push, status, diff]) expect((await refusal(run(context(), here()))).code, text.slice(0, 80)).toBe(code);
        expect(get(folder, ".lynxprompt/items.json")).toBe(text);
      }
      expect(server.seen.length).toBe(before);
      put(folder, { ".lynxprompt/items.json": good.replace(place, ".github/workflows/tidy") });
      answers = [true];
      expect((await refusal(pull(context(), { ...here() }))).code).toBe("no_place");
      expect(fs.existsSync(join(folder, ".github"))).toBe(false);
    });
  });

  describe("files of other people", () => {
    const publish = async (files: FileContent[], kind = "skill") => {
      const open = await collection(rt, other.id, { name: "Open" });
      const { id } = await make(files, kind, other, open);
      await rt.db.collection.update({ where: { id: open }, data: { visibility: "public" } });
      return { id, next: (version: number, next: FileContent[]) => call(other.session, "POST", `/items/${id}/versions`, { meta: { baseVersion: version, baseCollectionId: open, publicReviewed: true }, archive: writeZip(next) }) };
    };

    it("need a yes on the first install and for each new version, with every file named", async () => {
      const { id, next } = await publish([file("SKILL.md", head("tidy")), file("run.sh", "echo hi\n", true)]);
      answers = [true];
      await pull(context(), { ...here(), what: [id] });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/SKILL\.md[\s\S]*run\.sh {2}8 bytes {2}can be executed, a script/);
      await pull(context(), here());
      fs.rmSync(join(folder, ".agents"), { recursive: true });
      await pull(context(), here());
      expect(asked).toHaveLength(1);

      await next(1, [file("SKILL.md", head("tidy", "Two\n"))]);
      expect((await refusal(pull(context(), { ...here(), allowCommands: true }))).code).toBe("needs_answer");
      expect((await refusal(pull(context(), { ...here(), what: [`${id}@1`], allowCommands: true }))).code).toBe("other_version");
      answers = [true];
      await pull(context(), here());
      // All files are shown again, also the one that did not change
      expect(asked.at(-1)).toContain("run.sh");
      expect(asked.at(-1)).toContain("You agreed to another version");
      await next(2, [file("SKILL.md", head("tidy", "Three\n"))]);
      expect((await pull(context(), { ...here(), what: [`${id}@3`], allowCommands: true }))[0].version).toBe(3);
    });

    it("are never sent back", async () => {
      const { id } = await publish([file("AGENTS.md", "Tabs\n")], "instructions");
      await pull(context(), { ...here(), what: [id], to: ["AGENTS.md"] });
      expect(asked).toEqual([]);
      put(folder, { "AGENTS.md": "Spaces\n" });
      expect((await push(context(), { ...here(), yes: true })).refused.map((p) => p.code)).toEqual(["not_yours"]);
    });

    it("need a yes in a place for commands, whatever their kind says", async () => {
      const { id } = await publish([file("deploy.md", "Run it\n")], "instructions");
      expect((await refusal(pull(context(), { ...here(), what: [id], to: [".claude/commands/deploy.md"] }))).code).toBe("needs_answer");
      expect(tree(folder)).toEqual({});
    });
  });

  describe("pull", () => {
    it("writes both copies of a skill when Claude Code is there, and `push` asks which one is right when both were changed", async () => {
      put(folder, { "CLAUDE.md": "x" });
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: ["tidy"] });
      const twin = ".claude/skills/tidy";
      expect(tracked()[0].targets).toEqual([place, twin]);
      put(folder, { [`${place}/SKILL.md`]: head("tidy", "Another\n"), [`${twin}/SKILL.md`]: head("tidy", "Changed\n") });
      const refused = (await push(context(), here())).refused[0];
      expect([refused.code, refused.line.includes(`${place}, ${twin}`), refused.line.includes(`lynxp push ${place}`)]).toEqual(["copies_differ", true, true]);
      expect((await refusal(pull(context(), here()))).code).toBe("conflict");
      expect((await push(context(), { ...here(), what: [twin], yes: true })).pushed[0]).toMatchObject({ version: 2, sent: ["SKILL.md"] });
      expect(get(folder, `${place}/SKILL.md`)).toBe(head("tidy", "Changed\n"));

      put(folder, { [`${place}/SKILL.md`]: head("tidy", "Wrong\n") });
      expect((await refusal(pull(context(), { ...here(), what: [place] }))).code).toBe("needs_answer");
      answers = [true];
      await pull(context(), { ...here(), what: [place] });
      expect(asked.at(-1)).toContain("This replaces files that are here already");
      expect(get(folder, `${place}/SKILL.md`)).toBe(head("tidy", "Changed\n"));
      expect((await current(id)).version).toBe(2);
    });

    it("leaves files alone that no link covers", async () => {
      await make([file("SKILL.md", head("tidy"))]);
      put(folder, { [`${place}/SKILL.md`]: "mine", [`${place}/own.md`]: "own" });
      const before = tree(folder);
      expect((await refusal(pull(context(), { ...here(), what: ["tidy"] }))).line).toContain("--replace");
      answers = [false];
      expect((await refusal(pull(context(), { ...here(), what: ["tidy"] }))).code).toBe("declined");
      expect(tree(folder)).toEqual(before);
      await pull(context(), { ...here(), what: ["tidy"], replace: true });
      expect(get(folder, `${place}/own.md`)).toBe("own");
    });

    it("puts every file that it replaces into the question, when the caller wants that", async () => {
      const { id } = await make([file("SKILL.md", head("tidy")), file("bin", "theirs")]);
      const own = { [`${place}/SKILL.md`]: "mine", [`${place}/bin`]: "mine too" };
      put(folder, own);
      const before = tree(folder);
      const ask = () => pull(context(), { ...here(), what: [id], replace: "ask" });
      const refused = await refusal(ask());
      expect([refused.code, refused.line]).toEqual(["needs_answer", expect.stringContaining(`lynxp pull ${id} --to ${place} --replace`)]);
      answers = [false];
      expect((await refusal(ask())).code).toBe("declined");
      expect(asked.at(-1)).toContain(`This replaces files that are here already: ${place}/SKILL.md, ${place}/bin.`);
      expect(tree(folder)).toEqual(before);
      answers = [true];
      await ask();
      expect([get(folder, `${place}/bin`), asked.length]).toEqual(["theirs", 3]);

      // The same for a linked file that was edited here and on the server
      put(folder, { [`${place}/bin`]: "edited" });
      await save(me, id, 1, [file("bin", "newer")]);
      answers = [false];
      expect((await refusal(ask())).code).toBe("declined");
      expect([asked.at(-1), get(folder, `${place}/bin`)]).toEqual([expect.stringContaining(`already: ${place}/bin.`), "edited"]);
      answers = [true];
      await ask();
      expect(get(folder, `${place}/bin`)).toBe("newer");
    });

    it("asks before it takes out values that were filled in, when the caller wants that", async () => {
      const { id } = await make([file("SKILL.md", head("tidy", "[[NAME]]\n")), file("notes", "n")]);
      const reset = (replace: "ask" | true) => pull(context(), { ...here(), what: [id], replace });
      const fill = () => pull(context(), { ...here(), what: [id], values: { NAME: "LocalValue" }, replace: true });
      await fill();
      const before = tree(folder);
      [asked, answers] = [[], []];
      const refused = await refusal(reset("ask"));
      expect([refused.code, refused.line]).toEqual(["needs_answer", expect.stringContaining("--replace")]);
      answers = [false];
      expect((await refusal(reset("ask"))).code).toBe("declined");
      // Only the file with a value is written, so only that one is named
      expect(asked.at(-1)).toContain(`This removes the values that were filled in here. The server's files replace ${place}/SKILL.md.`);
      expect(tree(folder)).toEqual(before);
      answers = [true];
      await reset("ask");
      expect([get(folder, `${place}/SKILL.md`), asked.length, tracked()[0].filled]).toEqual([head("tidy", "[[NAME]]\n"), 3, undefined]);
      // A yes that was given before asks nothing
      await fill();
      asked = [];
      await reset(true);
      expect([get(folder, `${place}/SKILL.md`), asked]).toEqual([head("tidy", "[[NAME]]\n"), []]);
    });

    it("writes nothing of a collection when two items need one place", async () => {
      const two = await collection(rt, me.id, { name: "Two" });
      const [a, b] = [await make([file("AGENTS.md", "a")], "instructions", me, two, { repositoryPath: "" }), await make([file("AGENTS.md", "b")], "instructions", me, two, { repositoryPath: "" })];
      await make([file("SKILL.md", head("tidy"))], "skill", me, two);
      const refused = await refusal(pull(context(), { ...here(), what: ["Two"] }));
      expect([refused.code, refused.line.includes(a.id), refused.line.includes(b.id), refused.line.includes("AGENTS.md")]).toEqual(["clash", true, true, true]);
      expect(tree(folder)).toEqual({});
    });

    it("fills in values here only, and never sends them", async () => {
      const { id } = await make([file("AGENTS.md", "Use [[TOOL|tabs]] and [[other]].\n")], "instructions", me, me.personal, { repositoryPath: "" });
      await pull(context(), { ...here(), what: [id], values: { TOOL: "spaces" } });
      expect(get(folder, "AGENTS.md")).toBe("Use spaces and [[other]].\n");
      expect(tracked()[0]).toMatchObject({ filled: ["AGENTS.md"] });
      expect(get(folder, ".lynxprompt/items.json")).not.toContain("spaces");
      expect((await status(context(), here())).clean).toBe(true);
      put(folder, { "AGENTS.md": "Use spaces, always.\n" });
      expect((await push(context(), { ...here(), yes: true })).refused[0].code).toBe("filled");
      await save(me, id, 1, [file("AGENTS.md", "Now [[TOOL]].\n")]);
      expect((await refusal(pull(context(), { ...here(), replace: true }))).code).toBe("filled");
    });

    it("installs for the person with -g, and instructions only when they are named", async () => {
      const all = await collection(rt, me.id, { name: "All" });
      await make([file("SKILL.md", head("tidy"))], "skill", me, all);
      const { id } = await make([file("AGENTS.md", "Tabs\n")], "instructions", me, all, { repositoryPath: "" });
      await pull(context(), { cwd: folder, user: true, what: ["All"] });
      expect(Object.keys(tree(m.home))).toContain(".agents/skills/tidy/SKILL.md");
      expect(fs.existsSync(join(m.home, "AGENTS.md"))).toBe(false);
      expect((await refusal(pull(context(), { cwd: folder, user: true, what: [id] }))).line).toContain("--for");
      await pull(context(), { cwd: folder, user: true, what: [id], agent: "codex" });
      expect(get(m.home, ".codex/AGENTS.md")).toBe("Tabs\n");
      expect(JSON.parse(get(m.home, ".lynxprompt/items.json")).items.map((e: { targets: string[] }) => e.targets)).toEqual([["~/.agents/skills/tidy"], ["~/.codex/AGENTS.md"]]);
      put(m.home, { ".codex/AGENTS.md": "Spaces\n" });
      expect((await push(context(), { cwd: folder, user: true })).pushed[0].version).toBe(2);
      expect(tree(folder)).toEqual({});
      expect((await refusal(pull(context(), { cwd: m.home, what: [id] }))).code).toBe("no_folder");
    });

    it("gives the same items of a collection by its read link", async () => {
      const all = await collection(rt, me.id, { name: "Both" });
      await make([file("SKILL.md", head("tidy"))], "skill", me, all);
      await make([file("AGENTS.md", "Tabs\n")], "instructions", me, all, { repositoryPath: "" });
      const { secret } = (await call(me.session, "POST", "/tokens", { json: { name: "Link", role: "read_link", scope: "collection", collectionId: all, expiresInDays: 1 } })).body;
      answers = [true];
      const got = await pull(context(null), { ...here(), user: true, what: [`${server.url}/share#${secret}`] });
      expect(got.map((p) => p.targets)).toEqual([["~/.agents/skills/tidy"]]);
      expect(told.join()).toContain("left out");
    });

    it("refuses a version that is not the current one, whatever else names the item", async () => {
      const all = await collection(rt, me.id, { name: "Some" });
      const { id } = await make([file("AGENTS.md", "One\n")], "instructions", me, all, { repositoryPath: "" });
      await save(me, id, 1, [file("AGENTS.md", "Two\n")], [], all);
      for (const what of [[all, `${id}@1`], [`${id}@1`, all]]) expect((await refusal(pull(context(), { ...here(), what }))).code).toBe("other_version");
      expect(tree(folder)).toEqual({});
      expect(await pull(context(), { ...here(), what: [all, `${id}@2`] })).toHaveLength(1);
    });

    it("finishes an update that stopped in the middle", async () => {
      const { id } = await make([file("SKILL.md", head("tidy")), file("a.md", "1")]);
      await pull(context(), { ...here(), what: [id] });
      await save(me, id, 1, [file("SKILL.md", head("tidy", "2")), file("a.md", "2")]);
      put(folder, { [`${place}/a.md`]: "2" });
      expect((await pull(context(), here()))[0]).toMatchObject({ result: "updated", version: 2, written: [`${place}/SKILL.md`] });
    });
  });

  describe("push", () => {
    it("asks before it sends something that looks like a secret", async () => {
      put(folder, { "AGENTS.md": `Key: ghp_${"a".repeat(36)}\n` });
      const refused = await refusal(push(context(), { ...here(), what: ["AGENTS.md"] }));
      expect(refused.line).toContain("AGENTS.md:1");
      expect(refused.line).not.toContain("ghp_");
      expect(await rt.db.item.count()).toBe(0);
      answers = [true];
      expect((await push(context(), { ...here(), what: ["AGENTS.md"] })).pushed[0].result).toBe("created");
    });

    it("saves once when the answer of the server gets lost", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      put(folder, { [`${place}/SKILL.md`]: head("tidy", "Two\n") });
      let lost = 0;
      server.after = (request) => request.method === "POST" && lost++ === 0;
      expect((await push(context(), here())).pushed[0]).toMatchObject({ version: 2 });
      expect(lost).toBe(2);
      expect((await current(id)).version).toBe(2);
      expect((await status(context(), here())).clean).toBe(true);
    });

    it("sends one upload after the other, and waits while the server has no room for one", async () => {
      const names = ["one", "two", "three"];
      for (const name of names) await make([file("SKILL.md", head(name))]);
      await pull(context(), { ...here(), what: names });
      for (const name of names) put(folder, { [`.agents/skills/${name}/SKILL.md`]: head(name, "x") });
      // Two uploads of the same account that do not end, straight at the server
      const ends: (() => void)[] = [];
      const others = [0, 1].map(() => handle(new Request(`${server.url}/api/v2/items`, {
        method: "POST", headers: { authorization: `Bearer ${mine.bearer}`, "content-type": "multipart/form-data; boundary=x" }, duplex: "half",
        body: new ReadableStream({ start: (stream) => void ends.push(() => stream.close()) }),
      } as RequestInit)));
      const isUpload = (request: { method?: string }) => request.method === "POST";
      let [now, most, all] = [0, 0, 0];
      server.before = async (request) => { if (isUpload(request)) { all++; most = Math.max(most, ++now); } return false; };
      server.after = (request) => { if (isUpload(request)) now--; return false; };
      const ui = context();
      const tell = ui.ui.tell;
      ui.ui.tell = (text) => { tell(text); if (text.includes("asks to wait")) ends.splice(0).forEach((end) => end()); };
      const done = await push(ui, here());
      expect((await Promise.all(others)).map((r) => r.status)).toEqual([422, 422]);
      expect([done.pushed.map((p) => p.version), done.refused]).toEqual([[2, 2, 2], []]);
      expect(told.filter((t) => t.includes("asks to wait 5 seconds"))).toHaveLength(1);
      expect([most, all]).toEqual([1, 4]);
    }, 30_000);

    it("says that nothing was saved when the server never has room, and saves later", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      put(folder, { [`${place}/SKILL.md`]: head("tidy", "x") });
      let all = 0;
      server.before = (request, response) => {
        if (request.method !== "POST") return false;
        response.writeHead(429, { "retry-after": ++all === 1 ? "1" : "90", "content-type": "application/json" }).end('{"error":"rate_limited","message":"Wait.","details":{"retryAfterSeconds":1}}');
        return true;
      };
      const problem = await refusal(push(context(), here()));
      expect([problem.code, all]).toEqual(["rate_limited", 2]);
      expect(problem.line).toContain("for 90 seconds more, after 1 second of waiting. This request did nothing there");
      expect((await current(id)).version).toBe(1);
      server.before = null;
      expect((await push(context(), here())).pushed[0].version).toBe(2);
    });

    it("saves nothing for an item that is gone here, and saves the others", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await make([file("SKILL.md", head("second"))]);
      await pull(context(), { ...here(), what: ["tidy", "second"] });
      fs.rmSync(join(folder, place), { recursive: true });
      put(folder, { ".agents/skills/second/SKILL.md": head("second", "x") });
      const done = await push(context(), { ...here(), yes: true });
      expect([done.pushed.map((p) => p.name), done.refused.map((p) => p.code)]).toEqual([["second"], ["missing"]]);
      expect((await current(id)).version).toBe(1);
    });

    it("asks before it follows an item to another collection", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      const next = await collection(rt, me.id, { name: "Work" });
      await call(me.session, "POST", "/items/move", { json: { items: [{ itemId: id, baseVersion: 1, baseCollectionId: me.personal }], toCollectionId: next } });
      put(folder, { [`${place}/SKILL.md`]: head("tidy", "Two\n") });
      const { refused } = await push(context(), here());
      expect(refused[0].line).toContain("moved to the collection Work");
      expect((await current(id)).version).toBe(1);
      await push(context(), { ...here(), yes: true });
      expect(tracked()[0]).toMatchObject({ version: 2, collectionId: next });
    });

    it("keeps the folder and the name of a skill together, and the item follows", async () => {
      const { id } = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [id] });
      put(folder, { [`${place}/SKILL.md`]: head("neat") });
      expect((await push(context(), here())).refused[0].code).toBe("no_place");
      fs.renameSync(join(folder, place), join(folder, ".agents/skills/neat"));
      await push(context(), { ...here(), what: [".agents/skills/neat"], item: id });
      expect(tracked()).toMatchObject([{ id, version: 2, targets: [".agents/skills/neat"] }]);
      expect((await current(id)).name).toBe("neat");
      // A name that was given on the page is left alone
      await call(me.session, "PATCH", `/items/${id}`, { json: { baseUpdatedAt: (await current(id)).updatedAt, name: "My own name" } });
      put(folder, { ".agents/skills/neat/SKILL.md": head("neat", "More\n") });
      await push(context(), here());
      expect((await current(id)).name).toBe("My own name");
    });

    it("says so when the login may only read, and when a place is none", async () => {
      put(folder, { "AGENTS.md": "x", "docs/a.md": "x", "skills/tidy/SKILL.md": head("tidy") });
      // `lynxp login` refuses while the token is in the variable, so it is no step there
      expect(await refusal(push(context(await token(rt, me.id, "read")), { ...here(), what: ["AGENTS.md"] }))).toMatchObject({ code: "read_only", message: "The token in LYNXPROMPT_TOKEN may only read. A push needs a token that may write in the variable." });
      for (const path of ["docs/a.md", "skills/tidy"]) expect((await refusal(push(context(), { ...here(), what: [path] }))).code).toBe("no_place");
      expect((await refusal(push(context(), { ...here(), what: ["../x"] }))).code).toBe("no_place");
      put(folder, { [`${place}/SKILL.md`]: head("tidy"), ...Object.fromEntries(Array.from({ length: LIMITS.filesPerVersion }, (_, i) => [`${place}/${i}.md`, ""])) });
      expect((await refusal(push(context(), { ...here(), what: [place] }))).code).toBe("limit_exceeded");
    });

    it("goes on with the other places when one is none", async () => {
      put(folder, { "AGENTS.md": "x" });
      const { pushed, refused } = await push(context(), { ...here(), what: ["../x", "AGENTS.md"] });
      expect([pushed.map((p) => p.targets), refused.map((r) => [r.code, r.details.target])]).toEqual([[["AGENTS.md"]], [["no_place", "../x"]]]);
    });

    // A chmod does not close a folder on Windows, or for root
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("goes on with the other places when the folder of one is closed", async () => {
      put(folder, { "AGENTS.md": "x", "closed/AGENTS.md": "x" });
      fs.chmodSync(join(folder, "closed"), 0);
      try {
        const { pushed, refused } = await push(context(), { ...here(), what: ["closed/AGENTS.md", "AGENTS.md"] });
        expect([pushed.map((p) => p.targets), refused.map((r) => [r.code, r.details.target, r.line])]).toEqual([[["AGENTS.md"]], [["not_readable", "closed/AGENTS.md", expect.stringContaining("EACCES")]]]);
      } finally {
        fs.chmodSync(join(folder, "closed"), 0o755);
      }
    });

    it("refuses a link in the folder of a skill, and does not read behind it", async () => {
      put(m.base, { "secret/key.txt": "private" });
      put(folder, { [`${place}/SKILL.md`]: head("tidy") });
      fs.symlinkSync(join(m.base, "secret"), join(folder, place, "more"), "junction");
      expect((await refusal(push(context(), { ...here(), what: [place] }))).code).toBe("link_refused");
      expect(check(here(), m.env as NodeJS.ProcessEnv)[0].problems[0]).toContain("is a link");
    });
  });

  describe("links of version 4", () => {
    const old = (entries: object[]) => put(folder, { ".lynxprompt/blueprints.yml": YAML.stringify({ version: "1", blueprints: entries }) });
    const entry = (id: string, path: string, text: string, more = {}) => ({ id: `bp_${id}`, source: "private", file: path, name: "x", pulledAt: "2026-01-02T10:00:00.000Z", checksum: oldChecksum(text), editable: true, canPull: true, ...more });
    const single = (text: string) => make([file("AGENTS.md", text)], "instructions", me, me.personal, { repositoryPath: "" });

    it("send nothing before a fresh comparison and one yes in a terminal", async () => {
      const { id } = await single("One\n");
      old([entry(id, "AGENTS.md", "One\n")]);
      put(folder, { "AGENTS.md": "Two\n" });
      const before = get(folder, ".lynxprompt/blueprints.yml");
      expect((await status(context(), here())).old).toMatchObject([{ file: "AGENTS.md", outcome: "push" }]);
      expect(fs.existsSync(join(folder, ".lynxprompt/items.json"))).toBe(false);
      for (const more of [{}, { yes: true }, { what: ["AGENTS.md"], yes: true }, { what: ["AGENTS.md"], item: id, yes: true }]) {
        const got = await push(context(), { ...here(), ...more }).then((r) => r.refused[0], (e: Problem) => e);
        expect(got.code, JSON.stringify(more)).toBe("needs_answer");
      }
      expect((await current(id)).version).toBe(1);
      answers = [true];
      expect((await push(context(), here())).pushed[0].version).toBe(2);
      expect(asked.at(-1)).toContain("linked by version 4");
      put(folder, { "AGENTS.md": "Three\n" });
      expect((await push(context(), here())).pushed[0].version).toBe(3);
      expect(get(folder, ".lynxprompt/blueprints.yml")).toBe(before);
    });

    it("lose nothing when both sides changed, and let the person choose", async () => {
      const { id } = await single("Server\n");
      old([entry(id, "AGENTS.md", "Before\n")]);
      put(folder, { "AGENTS.md": "Mine\n" });
      await pull(context(), here());
      expect(told.join()).toContain("lynxp pull AGENTS.md --keep");
      expect((await push(context(), here())).refused[0].code).toBe("old_link");
      expect((await refusal(pull(context(), { ...here(), what: ["AGENTS.md"] }))).code).toBe("old_link");
      expect((await diff(context(), { ...here(), what: ["AGENTS.md"] }))[0].files[0].hunks![0].lines).toEqual([{ sign: "-", text: "Server" }, { sign: "+", text: "Mine" }]);
      expect(get(folder, "AGENTS.md")).toBe("Mine\n");
      await pull(context(), { ...here(), what: ["AGENTS.md"], keep: true });
      expect((await push(context(), here())).refused[0].code).toBe("needs_answer");
      answers = [true];
      await push(context(), here());
      expect((await current(id)).version).toBe(2);
    });

    it("keep the changed file of a skill, and take the files that version 4 did not know", async () => {
      const { id } = await make([file("SKILL.md", head("tidy", "Server\n")), file("notes.md", "Notes\n")]);
      old([entry(id, `${place}/SKILL.md`, head("tidy", "Before\n"))]);
      put(folder, { [`${place}/SKILL.md`]: head("tidy", "Mine\n") });
      const keep = () => pull(context(), { ...here(), what: [place], keep: true, yes: true });
      expect([(await refusal(keep())).code, fs.existsSync(join(folder, place, "notes.md"))]).toEqual(["needs_answer", false]);
      answers = [true];
      expect((await keep())[0]).toMatchObject({ result: "kept", written: [`${place}/notes.md`], removed: [] });
      expect(get(folder, `${place}/SKILL.md`)).toBe(head("tidy", "Mine\n"));
      answers = [true];
      expect((await push(context(), here())).pushed[0]).toMatchObject({ version: 2, sent: ["SKILL.md"], deleted: [] });
    });

    describe("with --keep", () => {
      const other = ".claude/skills/tidy";
      const at = (where: string, id: string) => entry(id, `${where}/SKILL.md`, head("tidy", "Before\n"));
      const mine_ = (where: string, text: string) => ({ [`${where}/SKILL.md`]: head("tidy", text) });
      const make_ = () => make([file("SKILL.md", head("tidy", "Server\n")), file("notes.md", "Notes\n")]);
      const keep = (...what: string[]) => pull(context(), { ...here(), what, keep: true, yes: true });
      const words = (text: string, nth: number) => { const [name, ...rest] = [...text.matchAll(/`lynxp ([^`]*)`/g)][nth][1].split(" "); return { name, rest }; };
      /** Types the nth command of a message. */
      const type = async (text: string, nth: number) => {
        const { rest } = words(text, nth);
        const to = rest.flatMap((w, i) => (w === "--to" ? [rest[i + 1]] : []));
        const what = rest.filter((w, i) => !w.startsWith("--") && rest[i - 1] !== "--to");
        answers = [true];
        return pull(context(), { ...here(), what, ...(to.length && { to }), keep: rest.includes("--keep"), yes: rest.includes("--yes") });
      };
      const refused = async (code: string, run: () => Promise<unknown>) => {
        const [before, seen] = [tree(folder), asked.length];
        const no = await refusal(run());
        expect([no.code, tree(folder), asked.length]).toEqual([code, before, seen]);
        return no.line;
      };
      const away = (where: string) => fs.renameSync(join(folder, where), join(folder, "away"));

      it("are refused when the item has two of them, however they are named", async () => {
        const { id } = await make_();
        old([at(place, id), at(other, id)]);
        put(folder, { ...mine_(place, "A\n"), ...mine_(other, "B\n") });
        for (const what of [[place, other], [other, place], [other], [place]]) {
          const text = await refused("usage", () => keep(...what));
          expect([text.includes(place), text.includes(other)]).toEqual([true, true]);
        }
        const text = await refused("usage", () => keep(place));
        away(other);
        expect((await type(text, 0))[0]).toMatchObject({ result: "kept", targets: [place], written: [`${place}/notes.md`] });
        await type(text, 1);
        expect(tracked()[0].targets).toEqual([place, other]);
        expect([get(folder, `${place}/SKILL.md`), get(folder, `${other}/SKILL.md`), get(folder, "away/SKILL.md")]).toEqual([head("tidy", "A\n"), head("tidy", "Server\n"), head("tidy", "B\n")]);
        // The changes come back, and that copy can be pushed
        put(folder, mine_(other, "B\n"));
        await push(context(), { ...here(), what: [other], yes: true });
        expect((await current(id)).version).toBe(2);
      });

      it("are refused beside a place that is linked already", async () => {
        const { id } = await make_();
        await pull(context(), { ...here(), what: [id], to: [place] });
        old([at(other, id)]);
        put(folder, mine_(other, "B\n"));
        await save(me, id, 1, [file("notes.md", "2\n")]);
        const text = await refused("usage", () => keep(other));
        away(other);
        expect((await type(text, 0))[0]).toMatchObject({ targets: [place], written: [`${place}/notes.md`] });
        await type(text, 1);
        expect([tracked()[0].targets, get(folder, `${other}/notes.md`), get(folder, "away/SKILL.md")]).toEqual([[place, other], "2\n", head("tidy", "B\n")]);
      });

      it("are refused together with another place", async () => {
        const { id } = await make_();
        old([at(place, id)]);
        put(folder, mine_(place, "A\n"));
        const text = await refused("usage", () => pull(context(), { ...here(), what: [place], to: [other], keep: true }));
        await refused("usage", () => pull(context(), { ...here(), what: [place], agent: "codex", keep: true }));
        await type(text, 0);
        await type(text, 1);
        expect([tracked()[0].targets, get(folder, `${place}/SKILL.md`), get(folder, `${other}/SKILL.md`)]).toEqual([[place, other], head("tidy", "A\n"), head("tidy", "Server\n")]);
        // The place of the link itself is no other one
        fs.rmSync(join(folder, ".lynxprompt/items.json"));
        fs.rmSync(join(folder, other), { recursive: true });
        answers = [true];
        expect((await pull(context(), { ...here(), what: [place], to: [place], keep: true }))[0].targets).toEqual([place]);
      });

      it("are missing without their file, whatever else is there", async () => {
        const { id } = await make_();
        old([at(place, id)]);
        put(folder, { [`${place}/notes.md`]: "me" });
        const text = await refused("missing", () => keep(place));
        expect(text).toContain(`${place}/SKILL.md is gone`);
        away(place);
        await type(text, 0);
        expect([get(folder, `${place}/SKILL.md`), get(folder, `${place}/notes.md`), get(folder, "away/notes.md")]).toEqual([head("tidy", "Server\n"), "Notes\n", "me"]);
      });

      it("do not bring back a file that goes while the command runs", async () => {
        const { id } = await single("Server\n");
        old([entry(id, "AGENTS.md", "Before\n")]);
        put(folder, { "AGENTS.md": "Mine\n" });
        let first: string | undefined, reads = 0;
        server.before = (request) => {
          first ??= request.url;
          if (request.url === first && ++reads === 2) fs.rmSync(join(folder, "AGENTS.md"));
          return false;
        };
        answers = [true];
        const no = await refusal(keep("AGENTS.md"));
        expect([no.code, no.line.includes("AGENTS.md is gone"), reads, fs.existsSync(join(folder, "AGENTS.md")), fs.existsSync(join(folder, ".lynxprompt/items.json"))]).toEqual(["missing", true, 2, false, false]);
      });

      it.skipIf(process.platform === "win32")("take the text of the server when only the execute bit differs here", async () => {
        for (const [mine, theirs] of [[0o755, false], [0o644, true]] as const) {
          const { id } = await make([file("AGENTS.md", "New\n", theirs)], "instructions", me, me.personal, { repositoryPath: "" });
          old([entry(id, "AGENTS.md", "Before\n")]);
          put(folder, { "AGENTS.md": "Before\n" });
          fs.chmodSync(join(folder, "AGENTS.md"), mine);
          answers = [true];
          expect((await keep("AGENTS.md"))[0]).toMatchObject({ result: "installed", written: ["AGENTS.md"] });
          await push(context(), { ...here(), what: ["AGENTS.md"], yes: true });
          const { version, manifest } = await current(id);
          expect([get(folder, "AGENTS.md"), version, manifest.files[0].sha256, manifest.files[0].executable]).toEqual(["New\n", 1, createHash("sha256").update("New\n").digest("hex"), theirs]);
          fs.rmSync(join(folder, ".lynxprompt"), { recursive: true });
        }
      });
    });

    it("take a newer version after one yes, and stop at a file that cannot be read", async () => {
      const { id } = await single("New\n");
      old([entry(id, "AGENTS.md", "Before\n"), { ...entry("sys_x", "b.md", ""), id: "sys_x" }, entry(id, "../AGENTS.md", "")]);
      put(folder, { "AGENTS.md": "Before\n" });
      expect((await refusal(pull(context(), here()))).code).toBe("needs_answer");
      expect(get(folder, "AGENTS.md")).toBe("Before\n");
      answers = [true];
      await pull(context(), here());
      expect(get(folder, "AGENTS.md")).toBe("New\n");
      expect(tracked()[0]).not.toHaveProperty("unconfirmed");
      put(folder, { ".lynxprompt/blueprints.yml": "blueprints: [" });
      for (const run of [pull, push, status, diff]) expect((await refusal(run(context(), here()))).code).toBe("tracking");
    });

    it("are not called equal when nothing was compared, and name the login that is missing", async () => {
      const { id } = await single("One\n");
      const kept = entry(id, "AGENTS.md", "One\n");
      old([kept, { ...kept, id: "sys_cursor", file: "sub/AGENTS.md" }, { ...kept, file: "notes.txt" }]);
      const needsLogin = `${server.url} does not show AGENTS.md without a login. If it is private, run \`lynxp login --server ${server.url}\` first.`;
      expect(await diff(context(), here())).toMatchObject([
        { target: "AGENTS.md", files: [{ state: "only on the server" }] },
        { target: "sub/AGENTS.md", unavailable: true, note: "sub/AGENTS.md: came from a built-in template of version 4. Those are gone." },
        { target: "notes.txt", unavailable: true, note: expect.stringContaining("so it is no longer linked.") },
      ]);
      expect(await refusal(diff(context(), { ...here(), what: ["sub/AGENTS.md"] }))).toMatchObject({ code: "old_link", line: expect.stringContaining("built-in template") });

      old([kept]);
      told = [];
      expect(await diff(context(null), here())).toEqual([{ id, name: null, kind: null, version: null, target: "AGENTS.md", files: [], unavailable: true }]);
      expect(told).toEqual([needsLogin]);
      for (const run of [diff, pull]) expect(await refusal(run(context(null), { ...here(), what: ["AGENTS.md"] }))).toMatchObject({ code: "not_found", line: needsLogin });
      const shown = await m.run(folder, ["diff"]);
      expect([shown.status, shown.out]).toEqual([0, "AGENTS.md: not compared, because the server does not show this item to you.\n"]);
      // Nothing stays where there is no file
      const note = async () => (await status(context(null), here())).old[0].note;
      expect(await note()).toBe("AGENTS.md: the server does not show its item to you.");
      put(folder, { "AGENTS.md": "One\n" });
      expect(await note()).toBe("AGENTS.md: the server does not show its item to you. The file stays as it is.");
    });

    it.each(["sys_cursor", `bp_${"0".repeat(32)}`])("say nothing of a place that has a newer link (%s)", async (id) => {
      const skill = `${place}/SKILL.md`;
      old([{ ...entry("x", "AGENTS.md", "One\n"), id }, { ...entry("x", skill, "One\n"), id }]);
      put(folder, { "AGENTS.md": "One\n", [skill]: head("tidy") });
      expect((await push(context(), { ...here(), what: ["AGENTS.md", place] })).pushed.map((p) => p.result)).toEqual(["created", "created"]);
      expect(await diff(context(), here())).toEqual([]);
      put(folder, { "AGENTS.md": "Two\n", [skill]: head("tidy", "Two\n") });
      told = [];
      for (const what of ["AGENTS.md", place, skill]) expect(await diff(context(), { ...here(), what: [what] }), what).toMatchObject([{ files: [{ state: "changed" }] }]);
      expect(await diff(context(), here())).toMatchObject([{ target: "AGENTS.md", version: 1 }, { target: place, version: 1 }]);
      expect(told).toEqual([]);
      // Without a login each place is named once, for the link that has it
      const hidden = `${server.url} does not show AGENTS.md, ${place} without a login.`;
      await status(context(null), here());
      expect(told).toEqual([expect.stringContaining(hidden)]);
      expect((await refusal(pull(context(null), here()))).line).toContain(hidden);
    });

    it("bring all copies of one item together", async () => {
      const { id } = await single("New\n");
      old([entry(id, "AGENTS.md", "Before\n"), entry(id, "sub/AGENTS.md", "Before\n")]);
      // 4.x did not look at the ends of lines, so the copies may differ in them
      put(folder, { "AGENTS.md": "Before\n", "sub/AGENTS.md": "Before\r\n" });
      answers = [true];
      await pull(context(), here());
      expect([get(folder, "AGENTS.md"), get(folder, "sub/AGENTS.md")]).toEqual(["New\n", "New\n"]);
      expect(tracked().map((e: { targets: string[] }) => e.targets)).toEqual([["AGENTS.md", "sub/AGENTS.md"]]);
      expect((await status(context(), here())).clean).toBe(true);
    });

    it("use the login that version 4 saved, and `logout` ends it on the server", async () => {
      const access = await token(rt, me.id, "write");
      const path = process.platform === "win32" ? "AppData/Roaming/lynxprompt-nodejs/Config/config.json" : process.platform === "darwin" ? "Library/Preferences/lynxprompt-nodejs/config.json" : ".config/lynxprompt-nodejs/config.json";
      // One server under two addresses
      const second = await token(rt, me.id, "read");
      put(m.home, { [path]: JSON.stringify({ apiUrl: server.url, tokens: { [server.url]: { token: access.bearer }, [`${server.url}/`]: { token: second.bearer } } }) });
      delete (m.env as Record<string, string | undefined>).LYNXPROMPT_API_URL;
      put(folder, { "AGENTS.md": "x" });
      expect((await push(context(null), { ...here(), what: ["AGENTS.md"] })).pushed).toHaveLength(1);
      // Without the server nothing is forgotten
      server.before = (request) => { request.socket.destroy(); return true; };
      expect((await refusal(logout(context(null)))).line).toContain("still saved here");
      expect(get(m.home, path)).toContain(access.bearer);
      server.before = null;
      expect(await logout(context(null))).toEqual({ server: server.url, revoked: true });
      for (const one of [access, second]) {
        expect((await call(one, "GET", "/me")).status).toBe(401);
        expect(get(m.home, path)).not.toContain(one.bearer);
      }
    });

    it("stay when `logout` names another server than the one in use", async () => {
      const access = await token(rt, me.id, "write");
      const elsewhere = await serve(async () => new Response(null, { status: 204 }));
      try {
        const settings = new Settings(m.env);
        settings.changeLogins((v) => { v.server = server.url; v.logins = { [server.url]: { token: access.bearer! }, [elsewhere.url]: { token: `lp_${"c".repeat(64)}` } }; });
        const before = settings.logins();
        for (const env of [server.url, undefined]) {
          if (env === undefined) delete (m.env as Record<string, string | undefined>).LYNXPROMPT_API_URL;
          server.seen.length = 0;
          const refused = await refusal(logout(context(null), { server: elsewhere.url, local: true }));
          expect([refused.code, server.seen, elsewhere.seen, new Settings(m.env).logins()]).toEqual(["other_server", [], [], before]);
        }
        expect(await logout(context(null), { server: `${server.url}/` })).toEqual({ server: server.url, revoked: true });
        expect([elsewhere.seen, Object.keys(new Settings(m.env).logins().logins)]).toEqual([[], [elsewhere.url]]);
        // The page of the CLI names this way to end the other one
        m.env.LYNXPROMPT_API_URL = elsewhere.url;
        expect(await logout(context(null))).toEqual({ server: elsewhere.url, revoked: true });
        expect(new Settings(m.env).logins().logins).toEqual({});
      } finally {
        await elsewhere.close();
      }
    });

    it("end their login on a server that is still of version 4", async () => {
      const seen: string[] = [];
      const v4 = await serve(async (request) => {
        seen.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get("authorization")}`);
        return new URL(request.url).pathname === "/api/cli-auth/revoke" ? Response.json({ success: true }) : new Response("<html>", { status: 404 });
      });
      const path = process.platform === "win32" ? "AppData/Roaming/lynxprompt-nodejs/Config/config.json" : process.platform === "darwin" ? "Library/Preferences/lynxprompt-nodejs/config.json" : ".config/lynxprompt-nodejs/config.json";
      put(m.home, { [path]: JSON.stringify({ apiUrl: v4.url, tokens: { [v4.url]: { token: "lp_old" } } }) });
      delete (m.env as Record<string, string | undefined>).LYNXPROMPT_API_URL;
      try {
        expect(await logout(context(null))).toEqual({ server: v4.url, revoked: true });
        expect(seen).toEqual(["DELETE /api/v2/token Bearer lp_old", "POST /api/cli-auth/revoke Bearer lp_old"]);
      } finally {
        await v4.close();
      }
    });
  });

  describe("two commands that change the login at once", () => {
    const saved = (as: As) => { new Settings(m.env).changeLogins((v) => { v.logins[server.url] = { token: as.bearer! }; }); };
    const live = async (as: As) => (await call(as, "GET", "/me")).status === 200;

    it("leave the newer login when one of them is `logout`", async () => {
      const [first, second] = [await token(rt, me.id, "write"), await token(rt, me.id, "write")];
      saved(first);
      server.before = (request) => { if (request.method === "DELETE") saved(second); return false; };
      expect(await logout(context(null))).toEqual({ server: server.url, revoked: true });
      expect([await live(first), await live(second), new Settings(m.env).logins().logins[server.url]?.token]).toEqual([false, true, second.bearer]);
      expect(told.join()).toContain("That login stays");
      server.before = null;
      await logout(context(null));
      expect([await live(second), new Settings(m.env).logins().logins]).toEqual([false, {}]);
    });

    it("leave no login on the server that nobody knows", async () => {
      const [first, second] = [await token(rt, me.id, "write"), await token(rt, me.id, "write")];
      saved(first);
      server.before = async (request) => {
        const [, id] = /logins\/(\w+)\/token/.exec(request.url!) ?? [];
        if (!id) return false;
        server.before = null;
        // Another login ends while this person types the code
        saved(second);
        const [, a, b] = /Code: (\w{4})-(\w{4})/.exec(told.join("\n"))!;
        const { role, scope, expiresInDays } = (await call(me.session, "GET", `/cli/logins/${id}`)).body;
        await call(me.session, "POST", `/cli/logins/${id}/approve`, { json: { code: `${a}${b}`, role, scope, expiresInDays } });
        return false;
      };
      await login(context(null), { browser: false });
      const now = new Settings(m.env).logins().logins[server.url].token;
      expect([await live(first), await live(second), await live({ bearer: now })]).toEqual([false, false, true]);
    });
  });

  describe("links on a machine without a login", () => {
    const shared = async () => {
      const mineOnly = await make([file("SKILL.md", head("tidy"))]);
      await pull(context(), { ...here(), what: [mineOnly.id] });
      const links = JSON.parse(get(folder, ".lynxprompt/items.json"));
      [m, told] = [new Machine(server.url), []];
      folder = m.project("clone");
      put(folder, { ".lynxprompt/items.json": JSON.stringify(links) });
      return links;
    };
    const needsLogin = () => expect.stringContaining(`${server.url} does not show ${place} without a login. If it is private, run \`lynxp login --server ${server.url}\` first.`);

    it("fail a pull that gets nothing, and name the login that is missing", async () => {
      await shared();
      expect(await refusal(pull(context(null), here()))).toMatchObject({ code: "not_found", line: needsLogin() });
      const got = await m.run(folder, ["pull", "--json"]);
      expect(got).toMatchObject({ status: 2, json: { ok: false, error: { code: "not_found", message: needsLogin() } } });
      expect(Object.keys(tree(folder))).toEqual([".lynxprompt/items.json"]);
      m.remove();
    });

    it("name that login in status and diff too", async () => {
      await shared();
      expect(await status(context(null), here())).toMatchObject({ clean: false, items: [{ server: "gone" }] });
      expect(told).toEqual([needsLogin()]);
      told = [];
      expect(await diff(context(null), here())).toMatchObject([{ unavailable: true }]);
      expect(told).toEqual([needsLogin()]);
      expect(await refusal(diff(context(null), { ...here(), what: [place] }))).toMatchObject({ code: "not_found", line: needsLogin() });
      m.remove();
    });

    it("bring what is public, and name the others", async () => {
      const open = await collection(rt, other.id, { name: "Open" });
      const everyone = await make([file("SKILL.md", head("open"))], "skill", other, open);
      await publicNow(rt, open);
      const links = await shared();
      expect(links.items).toHaveLength(1);
      const { body } = await call(other.session, "GET", `/items/${everyone.id}`);
      const { files } = body.manifest;
      put(folder, { ".lynxprompt/items.json": JSON.stringify({ ...links, items: [...links.items, { id: everyone.id, kind: "skill", version: 1, collectionId: open, updatedAt: body.updatedAt, targets: [".agents/skills/open"], files }] }) });
      answers = [true, true];
      expect((await pull(context(null), here())).map((i) => i.result).sort()).toEqual(["gone", "updated"]);
      expect(told).toContainEqual(needsLogin());
      // One item is still missing, and a script sees that in the exit code of `status`
      expect((await status(context(null), here())).clean).toBe(false);
      expect(get(folder, ".agents/skills/open/SKILL.md")).toBe(head("open"));
      m.remove();
    });

    it("are not settled by a status when only the file of version 4 names the item that is missing", async () => {
      const missing = await make([file("AGENTS.md", "One\n")], "instructions", me, me.personal, { repositoryPath: "" });
      put(folder, { "AGENTS.md": "One\n", ".lynxprompt/blueprints.yml": YAML.stringify({ version: "1", blueprints: [{ id: `bp_${missing.id}`, file: "AGENTS.md", checksum: oldChecksum("One\n") }] }) });
      expect(await status(context(null), here())).toMatchObject({ clean: false, old: [{ outcome: "gone" }] });
      expect(told).toContainEqual(expect.stringContaining("does not show AGENTS.md without a login"));
      expect(await m.run(folder, ["status"])).toMatchObject({ status: 1 });
      // With a login the item is known to be gone, and nothing is left to do
      await rt.db.item.delete({ where: { id: missing.id } });
      expect(await status(context(), here())).toMatchObject({ clean: true, old: [{ outcome: "gone" }] });
    });
  });

  it("says nothing of a login to a person who has one", async () => {
    const { id } = await make([file("SKILL.md", head("tidy"))]);
    await pull(context(), { ...here(), what: [id] });
    await rt.db.item.delete({ where: { id } });
    fs.rmSync(join(folder, ".agents"), { recursive: true });
    told = [];
    expect(await pull(context(), here())).toMatchObject([{ result: "gone" }]);
    expect(told).toEqual([`${server.url} does not show ${place} to you. It may be gone, or it needs another login.`]);
  });

  it("reports changes, news and items that are gone without changing a file", async () => {
    const [a, b, c] = [await make([file("SKILL.md", head("one"))]), await make([file("SKILL.md", head("two"))]), await make([file("SKILL.md", head("three"))])];
    await pull(context(), { ...here(), what: ["one", "two", "three"] });
    put(folder, { ".agents/skills/one/new.md": "x" });
    await save(me, b.id, 1, [file("SKILL.md", head("two", "x"))]);
    await rt.db.item.delete({ where: { id: c.id } });
    const before = tree(folder);
    const { items, clean } = await status(context(), here());
    expect(clean).toBe(false);
    expect(items.map((i) => [i.id, i.local, i.server, i.files.map((f) => f.state)])).toEqual([[a.id, "changed", "same", ["new"]], [b.id, "unchanged", "newer", []], [c.id, "unchanged", "gone", []]]);
    expect(tree(folder)).toEqual(before);
    await pull(context(), here());
    expect(fs.existsSync(join(folder, ".agents/skills/three/SKILL.md"))).toBe(true);
  });
});

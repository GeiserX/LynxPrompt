// @vitest-environment node
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import contract from "../../spec/database.json";
import findings from "../../spec/findings.json";
import { LIMITS, manifestOf, manifestText, openZip, pathRule, writeZip, reviewOf } from "../../packages/core/src";
import { archiveOf, listItems, readItem, searchPublic } from "@/server/items";
import { whoAsks } from "@/server/access";
import { newId } from "@/server/change";
import { allCollections, placesOf } from "@/server/lists";
import { folderOf } from "@/server/export";
import { seal } from "@/server/sealing";
import { Spool } from "@/server/spool";
import { handle } from "@/server/api/handler";
import { grantFirstAdmin, useRuntime, type Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { call, checkSchema, collection, endWorld, file, item, person, publicNow, request, signIn, skill, token, until, world, type Answer, type As, type Person } from "./world";

const contents = (zip: Buffer) => Object.fromEntries(openZip(zip, Infinity).map((e) => [e.shown, e.unpack(10_000_000)!.toString("utf8")]));

it("findings.json: finds exactly what each case says", () => {
  for (const c of findings.cases as any[]) {
    const files = c.files.map((f: any) => ({
      path: f.path, executable: f.executable ?? false,
      data: f.hex ? Buffer.from(f.hex, "hex") : Buffer.from(f.repeat ? f.repeat.before + f.repeat.text.repeat(f.repeat.times) : f.text),
    }));
    expect(reviewOf(c.kind, files, { itemId: null, version: null }).findings, JSON.stringify(c.files)).toEqual(c.findings);
  }
});

describe.runIf(base)("the library", () => {
  let rt: Runtime;
  let owner: Person;
  let as: As;
  beforeAll(async () => {
    rt = await world("library");
  }, 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);
  beforeEach(async () => {
    owner = await person(rt, { canPublish: true });
    as = owner.session;
  });
  const save = (id: string, baseVersion: number, more: { deleted?: string[]; note?: string }, archive?: Uint8Array) =>
    call(as, "POST", `/items/${id}/versions`, { meta: { baseVersion, baseCollectionId: owner.personal, ...more }, archive });

  describe("an item", () => {
    it("takes the description of a skill from its SKILL.md, unless the request gives one", async () => {
      const make = async (meta: object, archive = skill()) =>
        (await call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill", ...meta }, archive })).body.description;
      expect(await make({})).toBe("Tidies notes.");
      expect(await make({ name: "Another name" })).toBe("Tidies notes.");
      expect(await make({ description: "My own" })).toBe("My own");
      expect(await make({ description: null })).toBeNull();
      // The database does not keep this character
      expect(await make({}, writeZip([file("SKILL.md", '---\nname: odd\ndescription: "a\\0b"\n---\n')]))).toBeNull();
      expect(await make({ kind: "agent" }, writeZip([file("a.md", "---\ndescription: Reviews.\n---\n")]))).toBeNull();
    });

    it("is created, edited, restored and trimmed", async () => {
      const files = [file("run.sh", "echo ok\n", true), file("a.md", "a")];
      const made = await item(as, owner.personal, skill("tidy-notes", ...files));
      expect(made).toMatchObject({ name: "tidy-notes", version: 1, fileCount: 3, mine: true, repositoryPath: null });

      const two = await save(made.id, 1, { deleted: ["a.md"], note: "less" }, writeZip([file("b.md", "b")]));
      expect([two.status, two.body.created, two.body.item.version]).toEqual([201, true, 2]);
      const now = await call(as, "GET", `/items/${made.id}/archive`);
      expect(Object.keys(contents(now.bytes)).sort()).toEqual(["SKILL.md", "b.md", "run.sh"]);
      expect(now.headers.get("x-item-version")).toBe("2");
      expect(now.headers.get("content-disposition")).toBe('attachment; filename="tidy-notes-2.zip"');
      expect(now.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(openZip(now.bytes).find((e) => e.shown === "run.sh")!.executable).toBe(true);
      const { manifest } = (await call(as, "GET", `/items/${made.id}`)).body;
      expect(manifestText(manifest)).toBe(manifestText(manifestOf(openZip(now.bytes).map((e) => ({ path: e.shown, executable: e.executable, data: e.unpack(1000)! })))));

      const back = await call(as, "POST", `/items/${made.id}/versions/1/restore`, { json: { baseVersion: 2, baseCollectionId: owner.personal } });
      expect([back.status, back.body.item.version]).toEqual([201, 3]);
      expect(back.body.item.manifest).toEqual((made as any).manifest);
      const list = (await call(as, "GET", `/items/${made.id}/versions`)).body.data;
      expect(list.map((v: any) => [v.number, v.current, v.hasNote])).toEqual([[3, true, false], [2, false, true], [1, false, false]]);
      expect((await call(as, "GET", `/items/${made.id}/versions/2`)).body.note).toBe("less");
      expect(contents((await call(as, "GET", `/items/${made.id}/versions/1/archive`)).bytes)["a.md"]).toBe("a");

      const drop = (number: number, baseVersion = "3") => call(as, "DELETE", `/items/${made.id}/versions/${number}`, { query: { baseVersion } });
      expect((await drop(3)).body.details).toEqual({ currentVersion: 3 });
      expect((await drop(1, "2")).error).toBe("version_conflict");
      expect((await drop(1)).status).toBe(204);
      expect((await drop(1)).status).toBe(404);
      expect((await call(as, "POST", `/items/${made.id}/versions/1/restore`, { json: { baseVersion: 3, baseCollectionId: owner.personal } })).status).toBe(404);
    });

    it("does not get a new version when nothing changed", async () => {
      const made = await item(as, owner.personal);
      const same = await save(made.id, 1, { note: "again" }, skill());
      expect([same.status, same.body.created, same.body.item]).toEqual([200, false, made]);
      const restored = await call(as, "POST", `/items/${made.id}/versions/1/restore`, { json: { baseVersion: 1, baseCollectionId: owner.personal } });
      expect([restored.status, restored.body.created]).toEqual([200, false]);
      // The execute bit alone is a change
      expect((await save(made.id, 1, {}, writeZip([{ ...openFile(skill()), executable: true }]))).body.created).toBe(true);
    });

    it("has to stay what it is", async () => {
      const made = await item(as, owner.personal, skill("tidy-notes", file("a.md", "a")));
      expect((await save(made.id, 1, { deleted: ["SKILL.md"] })).body.details).toEqual({ kind: "skill", rule: "skill_file_missing" });
      expect((await save(made.id, 1, { deleted: ["b.md"] })).body.details).toEqual({ rule: "delete_unknown", paths: ["b.md"] });
      expect((await save(made.id, 1, { deleted: ["a.md"] }, writeZip([file("a.md", "b")]))).body.details).toEqual({ rule: "delete_and_upload", paths: ["a.md"] });
      expect((await save(made.id, 1, {}, writeZip([file("A.md", "b")]))).error).toBe("path_refused");
      const many = writeZip(Array.from({ length: LIMITS.filesPerVersion - 1 }, (_, i) => file(`n${i}`, "")));
      expect((await save(made.id, 1, {}, many)).body.details).toEqual({ limit: "filesPerVersion", max: 100, actual: 101 });
      expect(await rt.db.version.count({ where: { itemId: made.id } })).toBe(1);
    });

    it("takes its name from the files, when that is one", async () => {
      const place = owner.personal;
      const create = (kind: string, zip: Uint8Array) => call(as, "POST", "/items", { meta: { collectionId: place, kind }, archive: zip });
      expect((await create("instructions", writeZip([file("docs/AGENTS.md", "x")]))).body.name).toBe("AGENTS.md");
      const tooLong = await create("instructions", writeZip([file(`${"b".repeat(198)}.md`, "x")]));
      expect(tooLong.body.details.fields).toEqual([{ field: "meta.name", reason: "limit", limit: "nameCharacters" }]);
    });

    it("stores no readable content", async () => {
      const secret = "words-only-the-owner-knows";
      const made = await call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "instructions", name: "n", note: secret, repositoryPath: `packages/${secret}` }, archive: writeZip([file(`${secret}.md`, secret)]) });
      await call(as, "POST", "/collections", { json: { name: "n", repositoryRoot: secret } });
      expect(made.body.repositoryPath).toBe(`packages/${secret}`);
      for (const table of ["Item", "Version", "Collection"]) {
        const rows = await rt.pool.query(`SELECT t::text AS row FROM "${table}" t`);
        for (const { row } of rows.rows) {
          expect(row).not.toContain(secret);
          expect(row).not.toContain(Buffer.from(secret).toString("hex"));
        }
      }
      expect(contents(await archiveOf(rt, rt.db, (await rt.db.version.findFirstOrThrow({ where: { itemId: made.body.id } })).id))).toEqual({ [`${secret}.md`]: secret });
    });

    it("changes its texts apart from its files", async () => {
      const made = await item(as, owner.personal, writeZip([file("a.md", "a")]), "instructions");
      const change = (json: object) => call(as, "PATCH", `/items/${made.id}`, { json });
      const one = await change({ baseUpdatedAt: made.updatedAt, name: " New ", description: "d", repositoryPath: "docs" });
      expect(one.body).toMatchObject({ name: "New", description: "d", repositoryPath: "docs", version: 1 });
      expect((await change({ baseUpdatedAt: made.updatedAt, name: "Old" })).body.details).toEqual({ itemId: made.id, currentUpdatedAt: one.body.updatedAt });
      const cleared = await change({ baseUpdatedAt: one.body.updatedAt, description: null, repositoryPath: null });
      expect(cleared.body).toMatchObject({ name: "New", description: null, repositoryPath: null });
      expect(Date.parse(cleared.body.updatedAt)).toBeGreaterThan(Date.parse(one.body.updatedAt));
    });

    it("is shown with its own files, also when somebody saves between two reads", async () => {
      const made = await item(as, owner.personal, writeZip([file("a.md", "one")]), "instructions");
      let saves = 0;
      const db = new Proxy(rt.db, {
        get: (all, key) => key !== "$transaction" ? Reflect.get(all, key) : async (...how: Parameters<typeof all.$transaction>) => {
          const read = await all.$transaction(...how);
          expect((await save(made.id, ++saves, {}, writeZip([file("a.md", `longer and longer ${saves}`)]))).status).toBe(201);
          return read;
        },
      });
      const { item: shown, files } = await readItem({ ...rt, db }, await whoAsks(rt.db, request(as, "GET", "/me")), made.id);
      expect([shown.version, shown.size, files.map((f) => Buffer.from(f.data).toString())]).toEqual([1, 3, ["one"]]);
      expect(saves).toBeGreaterThan(0);
      await expect(readItem(rt, { kind: "nobody" }, made.id)).rejects.toMatchObject({ code: "not_found" });
    });

    it("does not take texts for everyone that were written for a private collection", async () => {
      const person1 = await person(rt, { canPublish: true });
      const as = person1.session;
      const [place, open] = [await collection(rt, person1.id), await collection(rt, person1.id, { visibility: "public" })];
      const [first, second, third] = [await item(as, place), await item(as, place), await item(as, person1.personal)];
      const seen = (...items: { id: string; updatedAt: string }[]) => items.map((i) => ({ itemId: i.id, version: 1, updatedAt: i.updatedAt }));
      const { updatedAt } = (await call(as, "GET", `/collections/${place}`)).body;
      const order = async () => (await call(as, "GET", "/items")).body.data.map((i: { id: string; updatedAt: string }) => [i.id, i.updatedAt]);
      const before = await order();
      expect((await call(as, "POST", `/collections/${place}/publish`, { json: { baseUpdatedAt: updatedAt, reviewed: seen(first, second) } })).status).toBe(200);
      // Nothing about the items is newer, so no list and no client takes them for changed
      expect(await order()).toEqual(before);
      const edit = (i: { id: string; updatedAt: string }, more = {}) => call(as, "PATCH", `/items/${i.id}`, { json: { baseUpdatedAt: i.updatedAt, name: "Of a client", ...more } });
      expect((await edit(first, { baseVisibility: "private" })).error).toBe("changed_since_read");
      expect((await call(as, "POST", "/items/move", { json: { toCollectionId: open, items: [{ itemId: third.id, baseVersion: 1, baseCollectionId: person1.personal }], reviewed: seen(third) } })).status).toBe(200);
      for (const more of [{}, { baseVisibility: "private" }, { baseVisibility: "public" }]) expect((await edit(third, more)).error).toBe("changed_since_read");
      expect((await edit(first, { baseVisibility: "public" })).body.name).toBe("Of a client");
      // The command line changes a description right after its push into the same collection, and names only the time
      expect((await edit(second)).body.name).toBe("Of a client");
    });

    it("stops at the number of items", async () => {
      const row = { kind: "agent" as const, name: "n", currentVersion: 1, collectionId: owner.personal, createdAt: new Date(), updatedAt: new Date() };
      await rt.db.item.createMany({ data: Array.from({ length: LIMITS.itemsPerUser - 1 }, (_, i) => ({ ...row, id: `${owner.id.slice(0, 20)}-${i}` })) });
      const create = () => call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill" }, archive: skill() });
      const answers = [...(await Promise.all([create(), create()])), await create()];
      expect(answers.map((a) => a.error ?? "ok").sort()).toEqual(["limit_exceeded", "limit_exceeded", "ok"]);
      expect(answers.find((a) => a.error)!.body.details).toEqual({ limit: "itemsPerUser", max: LIMITS.itemsPerUser, actual: LIMITS.itemsPerUser + 1 });
    });

    it("shows a review of what everyone would see", async () => {
      const made = await item(as, owner.personal, skill("tidy-notes", file("run.sh", "#!/bin/sh\necho ok\n", true)));
      const { body } = await call(as, "GET", `/items/${made.id}/review`);
      expect(body).toMatchObject({ itemId: made.id, version: 1, updatedAt: made.updatedAt, name: "tidy-notes", description: "Tidies notes.", files: [{ path: "SKILL.md" }, { path: "run.sh", executable: true }] });
      expect(body.findings.map((f: any) => f.fact)).toEqual(expect.arrayContaining(["executable", "script"]));
      const open = await collection(rt, owner.id, { visibility: "public" });
      const move = (reviewed?: object[]) => call(as, "POST", "/items/move", { json: { items: [{ itemId: made.id, baseVersion: 1, baseCollectionId: owner.personal }], toCollectionId: open, reviewed } });
      expect((await move()).body.details.reviews).toEqual([body]);
      expect((await move([{ itemId: body.itemId, version: body.version, updatedAt: body.updatedAt }])).status).toBe(200);
      const create = (publicReviewed?: boolean) => call(as, "POST", "/items", { meta: { collectionId: open, kind: "skill", name: "N", description: "D", publicReviewed }, archive: skill() });
      expect((await create()).body.details.reviews).toMatchObject([{ itemId: null, version: null, updatedAt: null, name: "N", description: "D", files: [{ path: "SKILL.md" }], findings: [] }]);
      expect((await create(true)).status).toBe(201);
    });
  });

  describe("lists", () => {
    const walk = async (who: As, path: string, query: Record<string, string> = {}, limit = 2) => {
      const seen: any[] = [];
      for (let cursor: string | null = null; ; ) {
        const { body }: Answer = await call(who, "GET", path, { query: { ...query, limit: `${limit}`, ...(cursor ? { cursor } : {}) } });
        expect(body.data.length).toBeLessThanOrEqual(limit);
        seen.push(...body.data);
        if (!(cursor = body.nextCursor)) return seen;
        expect(body.data).toHaveLength(limit);
      }
    };

    it("walk through every row once, in their order", async () => {
      const words = ["beta", "Alpha", "gamma", "alpha", "Beta"];
      for (const name of words) await call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill", name }, archive: skill() });
      // Rows of one moment are told apart by their id
      await rt.db.item.updateMany({ where: { collectionId: owner.personal, name: { in: ["beta", "Alpha", "gamma"] } }, data: { updatedAt: new Date("2027-01-01T00:00:00.123Z") } });
      const updated = await walk(as, "/items");
      expect(updated).toHaveLength(5);
      expect(updated).toEqual([...updated].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1)));
      expect((await walk(as, "/items", { sort: "name" })).map((i) => i.name.toLowerCase())).toEqual(["alpha", "alpha", "beta", "beta", "gamma"]);
      for (const name of ["b", "A", "c"]) await call(as, "POST", "/collections", { json: { name } });
      expect((await walk(as, "/collections")).map((c) => c.name)).toEqual(["Personal", "A", "b", "c"]);
      for (let i = 0; i < 5; i++) await token(rt, owner.id, "read");
      expect(new Set((await walk(as, "/tokens")).map((t) => t.id)).size).toBe(5);
      const [first] = updated;
      for (let v = 1; v < 5; v++) expect((await save(first.id, v, {}, writeZip([file("n", `${v}`)]))).status).toBe(201);
      expect((await walk(as, `/items/${first.id}/versions`)).map((v) => v.number)).toEqual([5, 4, 3, 2, 1]);
    });

    it("tell a page which collections a read link opens now", async () => {
      const who = await whoAsks(rt.db, request(as, "GET", "/me"));
      const [linked, revoked, program] = [await collection(rt, owner.id, { name: "A" }), await collection(rt, owner.id, { name: "B" }), await collection(rt, owner.id, { name: "C" })];
      const make = async (role: string, collectionId: string) => (await call(as, "POST", "/tokens", { json: { name: "Team", role, scope: "collection", collectionId, expiresInDays: 7 } })).body.token.id;
      await make("read_link", linked);
      await make("read", program);
      expect((await call(as, "DELETE", `/tokens/${await make("read_link", revoked)}`)).status).toBe(204);
      const places = placesOf(await allCollections(rt, who));
      expect(places.map((p) => [p.id, p.shared])).toEqual([[owner.personal, false], [linked, true], [revoked, false], [program, false]]);
    });

    it("tell a page that others cannot see a collection while its owner cannot publish", async () => {
      const who = await whoAsks(rt.db, request(as, "GET", "/me"));
      const open = await collection(rt, owner.id, { visibility: "public" });
      const places = async () => placesOf(await allCollections(rt, who)).map((p) => [p.id, p.public, p.hidden]);
      expect(await places()).toEqual([[owner.personal, false, false], [open, true, false]]);
      await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: false } });
      expect(await places()).toEqual([[owner.personal, false, false], [open, true, true]]);
      await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: true } });
      expect(await places()).toEqual([[owner.personal, false, false], [open, true, false]]);
    });

    it("go on in the API where a page of the website began, whatever the order of its filters", async () => {
      const who = await whoAsks(rt.db, request(as, "GET", "/me"));
      const open = await collection(rt, owner.id, { visibility: "public" });
      for (const collectionId of [open, open, open]) expect((await call(as, "POST", "/items", { meta: { collectionId, kind: "skill", name: "Same word", publicReviewed: true }, archive: skill() })).status).toBe(201);
      const query = { q: "word", kind: "skill" as const };
      for (const [first, path, more] of [
        [await listItems(rt, who, { ...query, sort: "name" }, { limit: 1 }), "/items", { sort: "name" }],
        [await listItems(rt, who, { sort: "updated", ...query, collection: open }, { limit: 1 }), "/items", { collection: open }],
        [await searchPublic(rt, query, { limit: 1 }), "/public/items", {}],
      ] as const) {
        const next = await call(as, "GET", path, { query: { ...query, ...more, limit: "2", cursor: first.nextCursor! } });
        expect([next.status, next.body.data?.length], path).toEqual([200, 2]);
        expect(next.body.data.map((i: { id: string }) => i.id)).not.toContain(first.data[0].id);
        // It is still a cursor of these filters only
        expect((await call(as, "GET", path, { query: { ...query, ...more, q: "same", cursor: first.nextCursor! } })).error).toBe("invalid_request");
      }
    });

    it("find words in name and description, and take signs as signs", async () => {
      const add = (name: string, description: string) => call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill", name, description }, archive: skill() });
      await add("Tidy NOTES", "for École days");
      await add("50%_done\\", "it's \"quoted\"");
      const find = async (q: string, more = {}) => (await call(as, "GET", "/items", { query: { q, ...more } })).body.data.map((i: any) => i.name);
      expect(await find("notes tidy")).toEqual(["Tidy NOTES"]);
      expect(await find("  école   note ")).toEqual(["Tidy NOTES"]);
      expect(await find("tidy missing")).toEqual([]);
      for (const q of ["%", "_", "\\", "50%", "'", "\"quoted"]) expect(await find(q), q).toEqual(["50%_done\\"]);
      expect(await find(" ")).toHaveLength(2);
      expect(await find("", { kind: "agent" })).toEqual([]);
    });

    it("find a word with an accent in both of its Unicode forms", async () => {
      const add = async (name: string) => (await call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill", name, description: "x" }, archive: skill() })).body.id as string;
      const [cafe, meeting] = [await add("Cafe\u0301 x"), await add("\u00c5rsm\u00f6te")];
      const find = async (q: string) => (await call(as, "GET", "/items", { query: { q } })).body.data.map((i: any) => i.id);
      for (const form of ["NFC", "NFD"]) {
        expect(await find("CAF\u00c9".normalize(form)), form).toEqual([cafe]);
        expect(await find("\u00e5rsm\u00f6te".normalize(form)), form).toEqual([meeting]);
      }
      // The name stays as it was given
      expect((await call(as, "GET", `/items/${cafe}`)).body.name).toBe("Cafe\u0301 x");
      await rt.db.user.update({ where: { id: owner.id }, data: { name: `Rene\u0301 ${owner.id}` } });
      const admin = await person(rt, { role: "admin" });
      expect((await call(admin.session, "GET", "/admin/users", { query: { q: `ren\u00e9 ${owner.id}` } })).body.data.map((u: any) => u.id)).toEqual([owner.id]);
    });

    it("read only readable columns", async () => {
      await item(as, owner.personal);
      const asked = vi.spyOn(pg.Client.prototype, "query");
      for (const [who, path] of [[as, "/items"], [{}, "/public/items"]] as const) expect((await call(who, "GET", path)).status).toBe(200);
      const texts = (asked.mock.calls as unknown[][]).map(([q]) => (typeof q === "string" ? q : (q as unknown as { text: string }).text));
      asked.mockRestore();
      expect(texts.filter((t) => t.includes('i."description"'))).toHaveLength(2);
      for (const sealed of ["repositoryPath", '"note"', '"manifest"', '"archive"']) expect(texts.join("\n")).not.toContain(sealed);
    });

    it("public search shows public items of accounts that may publish, and no account", async () => {
      const open = await collection(rt, owner.id, { name: "Open" });
      const word = `w${owner.id}`;
      const mine = await call(as, "POST", "/items", { meta: { collectionId: open, kind: "skill", name: word }, archive: skill() });
      const search = async () => (await call({}, "GET", "/public/items", { query: { q: word } })).body.data;
      expect(await search()).toEqual([]);
      await publicNow(rt, open);
      const [found] = await search();
      expect(found).toMatchObject({ id: mine.body.id, collectionName: "Open" });
      expect(JSON.stringify(found)).not.toContain(owner.id.concat("@"));
      expect(found).not.toHaveProperty("mine");
      await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: false } });
      expect(await search()).toEqual([]);
    });
  });

  describe("a collection", () => {
    it("the personal one keeps its name, stays private and stays", async () => {
      const { updatedAt } = (await call(as, "GET", `/collections/${owner.personal}`)).body;
      const base_ = { baseUpdatedAt: updatedAt };
      expect((await call(as, "PATCH", `/collections/${owner.personal}`, { json: { ...base_, name: "x" } })).error).toBe("personal_collection");
      expect((await call(as, "POST", `/collections/${owner.personal}/publish`, { json: { ...base_, reviewed: [] } })).error).toBe("personal_collection");
      expect((await call(as, "DELETE", `/collections/${owner.personal}`, { query: base_ })).error).toBe("personal_collection");
      expect((await call(as, "PATCH", `/collections/${owner.personal}`, { json: { ...base_, description: "d", repositoryRoot: "a/b" } })).body).toMatchObject({ description: "d", repositoryRoot: "a/b" });
    });

    it("is deleted only when it is empty and as it was read", async () => {
      const place = await collection(rt, owner.id);
      const { id } = await item(as, place);
      const { updatedAt } = (await call(as, "GET", `/collections/${place}`)).body;
      const drop = (baseUpdatedAt: string) => call(as, "DELETE", `/collections/${place}`, { query: { baseUpdatedAt } });
      expect((await drop("2020-01-01T00:00:00.000Z")).body.details).toEqual({ currentUpdatedAt: updatedAt });
      expect((await drop(updatedAt)).body.details).toEqual({ itemCount: 1 });
      await call(as, "DELETE", `/items/${id}`, { query: { baseVersion: "1", baseCollectionId: place } });
      expect((await drop(updatedAt)).status).toBe(204);
      expect((await drop(updatedAt)).status).toBe(404);
    });

    it("is published only as it was reviewed, and can go back", async () => {
      const place = await collection(rt, owner.id);
      const [a, b] = [await item(as, place), await item(as, place)];
      const { updatedAt } = (await call(as, "GET", `/collections/${place}`)).body;
      const publish = (reviewed: object[], base_ = updatedAt) => call(as, "POST", `/collections/${place}/publish`, { json: { baseUpdatedAt: base_, reviewed } });
      const right = [a, b].map((i) => ({ itemId: i.id, version: 1, updatedAt: i.updatedAt }));
      const wrong = [[], [right[0]], [right[0], right[0]], [...right, { ...right[0], itemId: "x" }], [right[0], { ...right[1], version: 2 }], [right[0], { ...right[1], updatedAt }]];
      for (const reviewed of wrong) {
        const { body } = await publish(reviewed);
        expect(body.details.items.sort((x: any, y: any) => (x.itemId < y.itemId ? -1 : 1))).toEqual([...right].sort((x, y) => (x.itemId < y.itemId ? -1 : 1)));
      }
      expect((await call({}, "GET", `/collections/${place}`)).status).toBe(404);
      const open = await publish(right);
      expect(open.body.visibility).toBe("public");
      expect((await call({}, "GET", `/collections/${place}`)).body).not.toHaveProperty("repositoryRoot");
      expect((await call({}, "GET", `/items/${a.id}/archive`)).status).toBe(200);
      expect((await call(as, "POST", `/collections/${place}/unpublish`, { json: { baseUpdatedAt: open.body.updatedAt } })).body.visibility).toBe("private");
      expect((await call({}, "GET", `/items/${a.id}/archive`)).status).toBe(404);
    });

    it("stops at the number of collections", async () => {
      const now = new Date();
      await rt.db.collection.createMany({ data: Array.from({ length: LIMITS.collectionsPerUser - 2 }, (_, i) => ({ id: `${owner.id.slice(0, 20)}_${i}`, userId: owner.id, name: "n", createdAt: now, updatedAt: now })) });
      const answers = await Promise.all([1, 2, 3].map(() => call(as, "POST", "/collections", { json: { name: "n" } })));
      expect(answers.map((a) => a.error ?? "ok").sort()).toEqual(["limit_exceeded", "limit_exceeded", "ok"]);
    });
  });

  describe("the account", () => {
    it("signs out everywhere at once", async () => {
      const kept = await token(rt, owner.id, "read");
      const second = await signIn(rt, owner.id);
      const out = await call(as, "DELETE", "/me/sessions");
      expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/);
      for (const old of [as, second]) expect((await call(old, "GET", "/me")).error).toBe("invalid_credential");
      expect((await call(kept, "GET", "/me")).status).toBe(200);
    });

    it("goes with everything it has, and nothing else", async () => {
      const other = await person(rt);
      const theirs = await item(other.session, other.personal);
      const place = await collection(rt, owner.id);
      await item(as, place);
      await token(rt, owner.id, "write", place);
      const now = new Date();
      await rt.db.verificationToken.create({ data: { identifier: owner.email, tokenHash: "a".repeat(64), expires: now } });
      await rt.db.account.create({ data: { id: `a-${owner.id.slice(0, 20)}`, userId: owner.id, type: "oauth", provider: "github", providerAccountId: owner.id } });
      const drop = (confirm: string) => call(as, "POST", "/me/delete", { json: { confirm } });
      for (const wrong of ["", owner.id, owner.email.toUpperCase()]) expect((await drop(wrong)).body.details.fields).toEqual([{ field: "confirm", reason: "value" }]);
      const gone = await drop(owner.email);
      expect(gone.status).toBe(204);
      expect(gone.headers.get("set-cookie")).toMatch(/Max-Age=0/);
      for (const table of Object.keys(contract.tables)) {
        const { rows } = await rt.pool.query(`SELECT count(*)::int AS n FROM "${table}" t WHERE t::text LIKE $1`, [`%${owner.id}%`]);
        expect(rows[0].n, table).toBe(0);
      }
      expect((await call(other.session, "GET", `/items/${theirs.id}`)).status).toBe(200);
    });

    it("without an address confirms with its id", async () => {
      await rt.db.user.update({ where: { id: owner.id }, data: { email: null, emailVerified: null } });
      expect((await call(as, "GET", "/me")).body.account.email).toBeNull();
      expect((await call(as, "POST", "/me/delete", { json: { confirm: owner.id } })).status).toBe(204);
    });

    it("exports everything, or only what is current", async () => {
      const place = await collection(rt, owner.id, { name: "Things" });
      const made = await item(as, place, skill("tidy-notes", file("run.sh", "echo ok\n", true)));
      await call(as, "POST", `/items/${made.id}/versions`, { meta: { baseVersion: 1, baseCollectionId: place, note: "n" }, archive: writeZip([file("a.md", "a")]) });
      const hidden = await token(rt, owner.id, "read");
      const all = await call(as, "GET", "/me/export");
      expect(all.headers.get("content-disposition")).toBe('attachment; filename="lynxprompt-export.zip"');
      const files = contents(all.bytes);
      const folder = `items/tidy-notes-${made.id}`;
      expect(Object.keys(files).sort()).toEqual(
        ["account.json", "collections.json", `${folder}/item.json`, `${folder}/versions/1/SKILL.md`, `${folder}/versions/1/run.sh`,
          `${folder}/versions/2/SKILL.md`, `${folder}/versions/2/a.md`, `${folder}/versions/2/run.sh`].sort()
      );
      checkSchema("ExportAccount", JSON.parse(files["account.json"]));
      const one = JSON.parse(files[`${folder}/item.json`]);
      checkSchema("ExportItem", one);
      expect(one.versions.map((v: any) => [v.number, v.note])).toEqual([[1, null], [2, "n"]]);
      for (const c of JSON.parse(files["collections.json"])) checkSchema("CollectionDetail", c);
      expect(openZip(all.bytes).find((e) => e.shown.endsWith("2/run.sh"))!.executable).toBe(true);
      expect(all.bytes.includes(hidden.bearer!)).toBe(false);
      const current = Object.keys(contents((await call(as, "GET", "/me/export", { query: { versions: "current" } })).bytes));
      expect(current.filter((p) => p.includes("versions/1/"))).toEqual([]);
      expect(current.filter((p) => p.includes("versions/2/"))).toHaveLength(3);
    });

    it.each([
      ["tidy-notes", "tidy-notes-0a"], ["../..\\C:\u202e/con.", "C-con-0a"], ["Café e\u0301 日本語", "Café-é-日本語-0a"], ["\u3164 \ufe0f?", "0a"],
      [`${"é".repeat(39)} ${"x".repeat(160)}`, `${"é".repeat(39)}-0a`], ["NUL", "NUL-0a"],
    ])("names the folder of %j in an export so that every system takes it", (name, folder) => {
      expect(folderOf(name, "0a")).toBe(folder);
      expect(pathRule(folder)).toBeNull();
    });

    it.each([
      ["tidy-notes", () => 'filename="tidy-notes-1.zip"'], ['a/b"; \\c\u202e.zip', () => 'filename="a-b-c-zip-1.zip"'], ["\u3164?", (id: string) => `filename="${id}-1.zip"`],
      ["Café 日本", (id: string) => `filename="${id}-1.zip"; filename*=UTF-8''Caf%C3%A9-%E6%97%A5%E6%9C%AC-1.zip`],
    ])("names the download of %j so that a person knows it and every system takes it", async (name, file) => {
      const { body: made } = await call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill", name }, archive: skill() });
      for (const path of ["archive", "versions/1/archive"]) {
        expect((await call(as, "GET", `/items/${made.id}/${path}`)).headers.get("content-disposition"), path).toBe(`attachment; ${file(made.id)}`);
      }
    });

    it("breaks an export off when a version does not open", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const made = await item(as, owner.personal);
      await rt.db.$executeRaw`UPDATE "Version" SET "archive" = set_byte("archive", 40, get_byte("archive", 40) # 1) WHERE "itemId" = ${made.id}`;
      const response = await handle(request(as, "GET", "/me/export"));
      expect(response.status).toBe(200);
      await expect(response.arrayBuffer()).rejects.toBeTruthy();
      expect(log.mock.calls.flat().join()).toContain("export broke off SealError Version.archive");
      log.mockRestore();
      const next = await vi.waitFor(async () => {
        const again = await handle(request(as, "GET", "/me/export"));
        expect(again.status).toBe(200);
        return again;
      });
      await next.body!.cancel();
    });

    it("runs one export of an account at a time, and ends one that nobody reads", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const open = await handle(request(as, "GET", "/me/export"));
      expect((await call(as, "GET", "/me/export")).error).toBe("rate_limited");
      await open.body!.cancel();
      await vi.waitFor(async () => {
        const next = await handle(request(as, "GET", "/me/export"));
        expect(next.status).toBe(200);
        await next.arrayBuffer();
      });
      log.mockRestore();
    });

    it("trusts the manifest that the server sealed, and no other", async () => {
      const made = await item(as, owner.personal);
      const { id } = await rt.db.version.findFirstOrThrow({ where: { itemId: made.id }, select: { id: true } });
      const files = ["a.md", "A.md"].map((path) => ({ path, size: 1, sha256: "0".repeat(64), executable: false }));
      const store = (rowId: string, text: string) => rt.db.version.update({ where: { id }, data: { manifest: new Uint8Array(seal(rt.keys, "Version.manifest", rowId, text)) } });
      const read = () => Promise.all([`/items/${made.id}`, `/items/${made.id}/versions/1`].map((path) => call(as, "GET", path)));
      // No client could save these two names together. A read that judges them again would do so each time
      await store(id, JSON.stringify({ format: 1, files }));
      for (const { status, body } of await read()) expect([status, body.manifest.files]).toEqual([200, files]);
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      for (const [rowId, text] of [[id, "{}"], [id, "null"], ["another", JSON.stringify({ format: 1, files })]] as const) {
        await store(rowId, text);
        expect((await read()).map((a) => a.status)).toEqual([500, 500]);
      }
      log.mockRestore();
    });

    it("writes the versions of an item one by one", async () => {
      const place = await collection(rt, owner.id);
      const made = await item(as, place, writeZip([file("a.md", "0")]), "instructions");
      for (let i = 1; i <= 20; i++) await call(as, "POST", `/items/${made.id}/versions`, { meta: { baseVersion: i, baseCollectionId: place, note: `${i} \u2028 "x"` }, archive: writeZip([file("a.md", `${i}`)]) });
      const written = vi.spyOn(JSON, "stringify");
      const { bytes } = await call(as, "GET", "/me/export");
      const longest = Math.max(...written.mock.results.map((r) => r.value?.length ?? 0));
      written.mockRestore();
      const text = contents(bytes)[`items/a-md-${made.id}/item.json`];
      expect(longest).toBeLessThan(text.length / 5);
      const one = JSON.parse(text);
      checkSchema("ExportItem", one);
      expect(one.versions.map((v: any) => [v.number, v.note])).toEqual(Array.from({ length: 21 }, (_, i) => [i + 1, i ? `${i} \u2028 "x"` : null]));
      expect(text).toBe(`${JSON.stringify(one, null, 2)}\n`);
    });

    it("ends an export that nobody reads, and not one that is read slowly", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await item(as, owner.personal, skill("tidy-notes", file("a.bin", randomBytes(300_000))));
      const busy = () => rt.pool.totalCount - rt.pool.idleCount;
      await until(() => busy() === 0);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const wait = async (ms: number) => { await new Promise((done) => setImmediate(done)); vi.advanceTimersByTime(ms); };
        const reader = (await handle(request(as, "GET", "/me/export"))).body!.getReader();
        const parts: Uint8Array[] = [];
        for (let part; !(part = await reader.read()).done; await wait(29_000)) parts.push(part.value!);
        expect(Object.keys(contents(Buffer.concat(parts))).some((p) => p.endsWith("/a.bin"))).toBe(true);
        expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(65_536);

        const timers = vi.spyOn(globalThis, "setTimeout");
        const left = await handle(request(as, "GET", "/me/export"));
        // Its first piece waits for a reader
        await until(() => timers.mock.calls.some(([, ms]) => ms === 30_000));
        timers.mockRestore();
        await wait(29_999);
        expect((await call(as, "GET", "/me/export")).error).toBe("rate_limited");
        await wait(1);
        await until(() => busy() === 0);
        const next = await handle(request(as, "GET", "/me/export"));
        expect(next.status).toBe(200);
        await next.arrayBuffer();
        await expect(left.arrayBuffer()).rejects.toThrow("nobody reads");
      } finally {
        vi.useRealTimers();
        log.mockRestore();
      }
    });

    it("exports more files than their directory fits in memory, and frees its temporary file however it ends", async () => {
      const made = await item(as, owner.personal);
      // Straight into the table: 90 versions of 100 empty files with long names
      const files = Array.from({ length: 100 }, (_, i) => file(`${"long name/".repeat(99)}${i}`, ""));
      const [archive, manifest] = [writeZip(files), manifestText(manifestOf(files))];
      const sealed = (column: "Version.archive" | "Version.manifest", id: string, plain: string | Uint8Array) => new Uint8Array(seal(rt.keys, column, id, plain));
      const rows = Array.from({ length: 90 }, (_, i) => ({ id: newId(), number: i + 2 }));
      for (const { id, number } of rows) {
        await rt.db.version.create({ data: { id, itemId: made.id, number, fileCount: 100, size: 0, archive: sealed("Version.archive", id, archive), manifest: sealed("Version.manifest", id, manifest), createdAt: new Date() } });
      }
      const closed = vi.spyOn(Spool.prototype, "close");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const large = () => handle(request(as, "GET", "/me/export"));
      const filesOfSpools = () => (closed.mock.contexts as unknown as { file?: { fd: number } }[]).map((spool) => spool.file?.fd);
      const names = () => readdirSync(tmpdir()).filter((name) => /^lynxprompt-[0-9a-f]{8}-/.test(name));

      const bytes = Buffer.from(await (await large()).arrayBuffer());
      expect(openZip(bytes, Infinity)).toHaveLength(9000 + 4);
      await until(() => closed.mock.settledResults.length === 1 && closed.mock.settledResults[0].type === "fulfilled");

      // The client goes away while the directory is in the file
      const reader = (await large()).body!.getReader();
      for (let read = 0; read < bytes.length * 0.9; ) read += (await reader.read()).value!.length;
      expect(names()).toEqual([]);
      await reader.cancel();
      await until(() => closed.mock.settledResults[1]?.type === "fulfilled");

      // The last version does not open
      await rt.db.version.update({ where: { id: rows.at(-1)!.id }, data: { archive: sealed("Version.archive", "another", archive) } });
      await expect((await large()).arrayBuffer()).rejects.toBeTruthy();
      await until(() => closed.mock.settledResults[2]?.type === "fulfilled");
      // Each one had a file, and it is closed
      expect(filesOfSpools()).toEqual([-1, -1, -1]);
      closed.mockRestore();
      log.mockRestore();
    }, 60_000);

    it("sees one moment in an export", async () => {
      const place = await collection(rt, owner.id);
      const made = [await item(as, place), await item(as, place), await item(as, place)];
      const response = await handle(request(as, "GET", "/me/export"));
      const reader = response.body!.getReader();
      const chunks = [(await reader.read()).value!];
      // The snapshot is taken. What happens now is not in it.
      const last = made.map((m) => m.id).sort().at(-1)!;
      expect((await call(as, "DELETE", `/items/${last}`, { query: { baseVersion: "1", baseCollectionId: place } })).status).toBe(204);
      for (let part; !(part = await reader.read()).done; ) chunks.push(part.value!);
      expect(Object.keys(contents(Buffer.concat(chunks)))).toContain(`items/tidy-notes-${last}/versions/1/SKILL.md`);
    });
  });

  it("a move looks for every item before it says that publishing is off", async () => {
    await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: false } });
    const [from, open] = [await collection(rt, owner.id), await collection(rt, owner.id, { visibility: "public" })];
    const { id } = await item(as, from);
    const move = (itemId: string) => call(as, "POST", "/items/move", { json: { items: [{ itemId, baseVersion: 1, baseCollectionId: from }], toCollectionId: open } });
    expect([(await move("missing")).error, (await move(id)).error]).toEqual(["not_found", "publishing_off"]);
  });

  // Rules that a wrong write could break without an error of the database
  describe("what the database leaves to the server", () => {
    it("the current version is the highest one, also when saves and deletions of versions run together", async () => {
      const place = await collection(rt, owner.id);
      const { id } = await item(as, place, writeZip([file("a.md", "0")]), "instructions");
      for (let round = 1; round <= 4; round++) {
        const { version } = (await call(as, "GET", `/items/${id}`)).body;
        const base = { baseVersion: version, baseCollectionId: place };
        const query = { baseVersion: `${version}`, baseCollectionId: place };
        await Promise.all([
          call(as, "POST", `/items/${id}/versions`, { meta: base, archive: writeZip([file("a.md", `${round}`)]) }),
          call(as, "POST", `/items/${id}/versions/1/restore`, { json: base }),
          call(as, "DELETE", `/items/${id}/versions/${version}`, { query }),
          call(as, "DELETE", `/items/${id}/versions/${version - 1}`, { query }),
        ]);
      }
      const [row] = await rt.db.$queryRaw<{ now: number; highest: number }[]>`
        SELECT i."currentVersion" AS now, max(v."number") AS highest FROM "Item" i JOIN "Version" v ON v."itemId" = i."id" WHERE i."id" = ${id} GROUP BY i."id"`;
      expect(row.now).toBe(row.highest);
      expect(row.now).toBeGreaterThan(1);
    });

    it("a token names a collection of its own account, and a read link never the personal one", async () => {
      const other = await person(rt, { canPublish: true });
      const open = await collection(rt, other.id, { visibility: "public" });
      const mine = await collection(rt, owner.id);
      const make = async (role: string, collectionId: string) => {
        const answer = await call(as, "POST", "/tokens", { json: { name: "t", role, scope: "collection", collectionId } });
        return answer.error ?? answer.status;
      };
      for (const role of ["read", "write", "read_link"]) for (const theirs of [open, other.personal]) expect(await make(role, theirs)).toBe("not_found");
      expect([await make("read_link", owner.personal), await make("read_link", mine), await make("read", owner.personal)]).toEqual(["personal_collection", 201, 201]);
      const tokens = await rt.db.apiToken.findMany({ where: { userId: owner.id, collectionId: { not: null } }, include: { collection: true } });
      expect(tokens.length).toBe(2);
      for (const { role, collection: place } of tokens) expect([place!.userId, role === "read_link" && place!.isPersonal]).toEqual([owner.id, false]);
    });
  });

  describe("the admin pages", () => {
    let admin: Person;
    beforeEach(async () => {
      admin = await person(rt, { role: "admin" });
    });

    it("list accounts with numbers, and no item", async () => {
      await item(as, owner.personal, skill("a-private-name"));
      const { body } = await call(admin.session, "GET", "/admin/users", { query: { q: owner.id.slice(0, 12).toUpperCase() } });
      expect(body.data).toEqual([expect.objectContaining({ id: owner.id, email: owner.email, itemCount: 1, storedBytes: 4096, canPublish: true, role: "user" })]);
      expect(JSON.stringify(body)).not.toContain("a-private-name");
    });

    it("stop and allow publishing at once", async () => {
      const place = await collection(rt, owner.id);
      const { id } = await item(as, place);
      await publicNow(rt, place);
      const set = (canPublish: boolean) => call(admin.session, "PATCH", `/admin/users/${owner.id}`, { json: { canPublish } });
      expect((await set(false)).body.canPublish).toBe(false);
      expect((await call({}, "GET", `/items/${id}`)).status).toBe(404);
      expect((await call(as, "GET", `/items/${id}`)).status).toBe(200);
      expect((await set(true)).body.canPublish).toBe(true);
      expect((await call({}, "GET", `/items/${id}`)).status).toBe(200);
      expect((await call(admin.session, "PATCH", "/admin/users/nobody", { json: { canPublish: true } })).status).toBe(404);
    });

    it("open and close sign-up, unless the operator closed it", async () => {
      const set = (signupOpen: boolean) => call(admin.session, "PATCH", "/admin/settings", { json: { signupOpen } });
      expect((await set(false)).body).toMatchObject({ signupOpen: false, signupClosedByOperator: false, maxBytes: LIMITS.storedBytesPerInstance });
      expect((await set(true)).body.signupOpen).toBe(true);
      useRuntime({ ...rt, signupClosedByOperator: true });
      expect((await call(admin.session, "GET", "/admin/settings")).body).toMatchObject({ signupOpen: false, signupClosedByOperator: true });
      expect((await set(true)).body.details.fields).toEqual([{ field: "signupOpen", reason: "value" }]);
      expect((await set(false)).status).toBe(200);
      useRuntime(rt);
      expect((await set(true)).status).toBe(200);
    });

    it("the first admin is the verified owner of the configured address", async () => {
      const role = async () => (await rt.db.user.findUniqueOrThrow({ where: { id: owner.id } })).role;
      await rt.db.user.update({ where: { id: owner.id }, data: { emailVerified: null } });
      await grantFirstAdmin(rt.pool, owner.email);
      expect(await role()).toBe("user");
      await rt.db.user.update({ where: { id: owner.id }, data: { emailVerified: new Date() } });
      for (const address of [undefined, "", " ", "somebody@example.com"]) await grantFirstAdmin(rt.pool, address);
      expect(await role()).toBe("user");
      const { updatedAt } = await rt.db.user.update({ where: { id: owner.id }, data: { updatedAt: new Date(Date.now() + 5000) } });
      await grantFirstAdmin(rt.pool, ` ${owner.email.toUpperCase()} `);
      expect(await role()).toBe("admin");
      const changed = (await rt.db.user.findUniqueOrThrow({ where: { id: owner.id } })).updatedAt;
      expect(changed.getTime()).toBe(updatedAt.getTime() + 1);
      // The next start has nothing to do
      await grantFirstAdmin(rt.pool, owner.email);
      expect((await rt.db.user.findUniqueOrThrow({ where: { id: owner.id } })).updatedAt).toEqual(changed);
    });
  });
});

const openFile = (zip: Buffer) => {
  const [entry] = openZip(zip);
  return { path: entry.shown, executable: entry.executable, data: entry.unpack(1000)! };
};

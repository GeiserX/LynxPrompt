// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeZip } from "../../packages/core/src";
import { sha256, whoAsks, type Who } from "@/server/access";
import { getMe } from "@/server/accounts";
import { getSettings, listUsers } from "@/server/admin";
import { getCliLogin } from "@/server/cli-logins";
import { getCollection, listCollections } from "@/server/collections";
import { exportMe } from "@/server/export";
import { downloadItem, downloadVersion, findItem, getItem, getVersion, listItems, listVersions, restoreVersion, reviewItem, saveVersion } from "@/server/items";
import { withoutPlace } from "@/server/placement";
import { listTokens } from "@/server/tokens";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases, urlOf, withClient } from "./databases";
import { call, collection, endWorld, file, item, person, request, signIn, skill, token, world, type Answer, type As, type Person } from "./world";

// What a request finds when it had to wait for another one, or when another one
// ran between two of its reads.

const verifier = "v".repeat(43);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.runIf(base)("a request that waits", () => {
  let rt: Runtime;
  let owner: Person;
  beforeAll(async () => {
    rt = await world("waiting");
  }, 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);
  beforeEach(async () => {
    owner = await person(rt, { canPublish: true, role: "admin" });
  });

  /** Holds a row while `requests` queue behind it in this order. `then` runs before the row is free. */
  async function behind(row: [sql: string, id?: string], requests: (() => Promise<Answer>)[], then: (sql: (text: string, values?: unknown[]) => Promise<unknown>) => Promise<unknown> = async () => {}): Promise<Answer[]> {
    const db = await rt.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query(`${row[0]} FOR UPDATE`, row.slice(1));
      const waiting: Promise<Answer>[] = [];
      for (const ask of requests) {
        waiting.push(ask());
        // Over another connection: within one transaction this view does not change
        const queued = async () => (await rt.pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount;
        await vi.waitFor(async () => expect(await queued()).toBe(waiting.length), { timeout: 10_000, interval: 10 });
      }
      await then((text, values) => db.query(text, values));
      await db.query("COMMIT");
      return await Promise.all(waiting);
    } finally {
      await db.query("ROLLBACK");
      db.release();
    }
  }
  const INSTANCE: [string] = [`SELECT 1 FROM "Instance"`];
  const user = (id: string): [string, string] => [`SELECT 1 FROM "User" WHERE "id" = $1`, id];
  const login = (id: string): [string, string] => [`SELECT 1 FROM "CliSession" WHERE "id" = $1`, id];

  async function startLogin() {
    const { body } = await call({}, "POST", "/cli/logins", {
      json: { codeChallenge: createHash("sha256").update(verifier).digest("base64url"), machine: "m", role: "read", scope: "all" },
    });
    return body as { loginId: string; code: string };
  }
  const approve = (as: As, { loginId, code }: { loginId: string; code: string }) =>
    call(as, "POST", `/cli/logins/${loginId}/approve`, { json: { code, role: "read", scope: "all", expiresInDays: 1 } });
  const loginRow = (id: string) => rt.db.cliSession.findUniqueOrThrow({ where: { id } });

  it("a version that was deleted while its restore waited stays deleted", async () => {
    const place = await collection(rt, owner.id);
    const as = owner.session;
    const { id } = await item(as, place, writeZip([file("a.md", "one")]), "instructions");
    const bases = { baseVersion: 2, baseCollectionId: place };
    expect((await call(as, "POST", `/items/${id}/versions`, { meta: { ...bases, baseVersion: 1 }, archive: writeZip([file("a.md", "two")]) })).status).toBe(201);
    const [deleted, restored] = await behind(INSTANCE, [
      () => call(as, "DELETE", `/items/${id}/versions/1`, { query: { baseVersion: "2" } }),
      () => call(as, "POST", `/items/${id}/versions/1/restore`, { json: bases }),
    ]);
    expect([deleted.status, restored.error]).toEqual([204, "not_found"]);
    expect((await call(as, "GET", `/items/${id}/versions`)).body.data.map((v: any) => v.number)).toEqual([2]);
  });

  describe("changes nothing when its credential ended meanwhile", () => {
    /** One change per lock that a request can wait for: what it asks, the row, and whether it was done. */
    const CHANGES: Record<string, (as: As) => Promise<{ row: [string, string?]; ask: () => Promise<Answer>; done: () => Promise<boolean> }>> = {
      "a new item, behind the instance": async (as) => ({
        row: INSTANCE, ask: () => call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill" }, archive: skill() }),
        done: async () => (await rt.db.item.count({ where: { collectionId: owner.personal } })) > 0,
      }),
      "a new item, behind the account": async (as) => ({
        row: user(owner.id), ask: () => call(as, "POST", "/items", { meta: { collectionId: owner.personal, kind: "skill" }, archive: skill() }),
        done: async () => (await rt.db.item.count({ where: { collectionId: owner.personal } })) > 0,
      }),
      "the settings of the server": async (as) => {
        await rt.db.instance.updateMany({ data: { signupOpen: true } });
        return {
          row: INSTANCE, ask: () => call(as, "PATCH", "/admin/settings", { json: { signupOpen: false } }),
          done: async () => !(await rt.db.instance.findFirstOrThrow()).signupOpen,
        };
      },
      "the approval of a CLI login": async (as) => {
        const started = await startLogin();
        return { row: login(started.loginId), ask: () => approve(as, started), done: async () => (await loginRow(started.loginId)).status !== "pending" };
      },
      "the denial of a CLI login": async (as) => {
        const { loginId } = await startLogin();
        return { row: login(loginId), ask: () => call(as, "POST", `/cli/logins/${loginId}/deny`), done: async () => (await loginRow(loginId)).status !== "pending" };
      },
    };

    it.each(Object.keys(CHANGES))("%s: the session ran out", async (name) => {
      const as = await signIn(rt, owner.id);
      const { row, ask, done } = await CHANGES[name](as);
      const expires = new Date(Date.now() + 1000);
      await rt.db.session.updateMany({ where: { tokenHash: sha256(as.cookie!) }, data: { expires } });
      const [answer] = await behind(row, [ask], () => wait(expires.getTime() - Date.now() + 50));
      expect([answer.error, await done()]).toEqual(["invalid_credential", false]);
    });

    it.each(Object.keys(CHANGES))("%s: the session was ended", async (name) => {
      const as = await signIn(rt, owner.id);
      const { row, ask, done } = await CHANGES[name](as);
      const [answer] = await behind(row, [ask], (sql) => sql(`DELETE FROM "Session" WHERE "tokenHash" = $1`, [sha256(as.cookie!)]));
      expect([answer.error, await done()]).toEqual(["invalid_credential", false]);
    });

    it("a new item: the token ran out", async () => {
      const as = await token(rt, owner.id, "write");
      const { row, ask, done } = await CHANGES["a new item, behind the account"](as);
      const expiresAt = new Date(Date.now() + 1000);
      await rt.db.apiToken.update({ where: { id: as.id }, data: { expiresAt } });
      const [answer] = await behind(row, [ask], () => wait(expiresAt.getTime() - Date.now() + 50));
      expect([answer.error, await done()]).toEqual(["invalid_credential", false]);
    });

    it("a new item: the token was revoked", async () => {
      const as = await token(rt, owner.id, "write");
      const { row, ask, done } = await CHANGES["a new item, behind the account"](as);
      const [answer] = await behind(row, [ask], (sql) => sql(`UPDATE "ApiToken" SET "revokedAt" = now() WHERE "id" = $1`, [as.id]));
      expect([answer.error, await done()]).toEqual(["invalid_credential", false]);
    });

    it("the settings of the server: the account is no admin any more", async () => {
      const { row, ask, done } = await CHANGES["the settings of the server"](owner.session);
      const [answer] = await behind(row, [ask], (sql) => sql(`UPDATE "User" SET "role" = 'user' WHERE "id" = $1`, [owner.id]));
      expect([answer.error, await done()]).toEqual(["not_found", false]);
    });
  });

  describe("a CLI login that ran out while a request waited for it", () => {
    const runsOut = async (id: string) => {
      const expiresAt = new Date(Date.now() + 1000);
      await rt.db.cliSession.update({ where: { id }, data: { expiresAt } });
      return () => wait(expiresAt.getTime() - Date.now() + 50);
    };

    it("is not denied any more", async () => {
      const { loginId } = await startLogin();
      const [answer] = await behind(login(loginId), [() => call(owner.session, "POST", `/cli/logins/${loginId}/deny`)], await runsOut(loginId));
      expect([answer.body?.details, (await loginRow(loginId)).status]).toEqual([{ reason: "expired" }, "pending"]);
    });

    it("does not hand out its token", async () => {
      const started = await startLogin();
      expect((await approve(owner.session, started)).status).toBe(204);
      const collect = () => call({}, "POST", `/cli/logins/${started.loginId}/token`, { json: { codeVerifier: verifier } });
      const [answer] = await behind(login(started.loginId), [collect], await runsOut(started.loginId));
      expect(answer.body?.details).toEqual({ reason: "expired" });
      expect((await loginRow(started.loginId)).status).toBe("approved");
    });
  });

  /** The runtime, where `work` runs after the first query of a request that reads items. */
  function between(work: () => Promise<unknown>): Runtime {
    let first = true;
    const hooked = <T extends object>(db: T): T =>
      new Proxy(db, {
        get(target, key) {
          const real = Reflect.get(target, key) as any;
          if (key === "$transaction") return (inside: (tx: object) => unknown, options: object) => real.call(target, (tx: object) => inside(hooked(tx)), options);
          if (key !== "$queryRaw") return typeof real === "function" ? real.bind(target) : real;
          return async (...args: unknown[]) => {
            const rows = await real.apply(target, args);
            if (first) { first = false; await work(); }
            return rows;
          };
        },
      });
    return { ...rt, db: hooked(rt.db) };
  }
  const whoIs = (as: As) => whoAsks(rt.db, request(as, "GET", "/"));
  const instructions = async (text: string) => (await item(owner.session, owner.personal, writeZip([file("a.md", text)]), "instructions")).id;
  const save = (who: Who, id: string, number: number, text: string, on = rt) =>
    saveVersion(on, who, id, { baseVersion: number, baseCollectionId: owner.personal, deleted: [], publicReviewed: false }, writeZip([file("a.md", text)]));

  it("a history that is read while a version is saved shows one moment", async () => {
    const id = await instructions("0");
    const who = await whoIs(owner.session);
    const list = await listVersions(between(() => save(who, id, 1, "1")), who, id, { limit: 50 });
    expect(list.data.map((v) => [v.number, v.current])).toEqual([[1, true]]);
    expect(await getVersion(between(() => save(who, id, 2, "2")), who, id, 2)).toMatchObject({ number: 2, current: true });
    expect((await listVersions(rt, who, id, { limit: 50 })).data.map((v) => [v.number, v.current])).toEqual([[3, true], [2, false], [1, false]]);
  });

  describe("a save or restore that would change nothing", () => {
    const same = { save: (who: Who, id: string, on: Runtime) => save(who, id, 1, "one", on),
      restore: (who: Who, id: string, on: Runtime) => restoreVersion(on, who, id, 1, { baseVersion: 1, baseCollectionId: owner.personal, publicReviewed: false }) };

    it.each(["save", "restore"] as const)("%s: says so only while its bases and its credential hold", async (what) => {
      const id = await instructions("one");
      const as = await signIn(rt, owner.id);
      const [who, other] = [await whoIs(as), await whoIs(owner.session)];
      const ask = (work: () => Promise<unknown>) => same[what](who, id, between(work));
      expect(await ask(async () => {})).toMatchObject({ created: false, item: { version: 1, collectionId: owner.personal } });

      const place = await collection(rt, owner.id);
      const move = (collectionId: string) => rt.db.item.update({ where: { id }, data: { collectionId } });
      await expect(ask(() => move(place))).rejects.toMatchObject({ code: "changed_since_read" });
      await move(owner.personal);
      await expect(ask(() => rt.db.session.deleteMany({ where: { tokenHash: sha256(as.cookie!) } }))).rejects.toMatchObject({ code: "invalid_credential" });
      await expect(same[what](other, id, between(() => save(other, id, 1, "two")))).rejects.toMatchObject({ code: "version_conflict", details: { currentVersion: 2 } });
    });
  });

  describe("a read shows one moment", () => {
    /** Asks, and does `then` when the request waits for this table: after its check, before it reads there. */
    async function whileItWaits(table: string, ask: () => Promise<Answer>, then: string[]): Promise<Answer> {
      const db = await rt.pool.connect();
      try {
        await db.query(`BEGIN; LOCK TABLE "${table}"`);
        const answer = ask();
        const queued = async () => (await rt.pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount;
        await vi.waitFor(async () => expect(await queued()).toBe(1), { timeout: 10_000, interval: 10 });
        for (const sql of then) await db.query(sql);
        await db.query("COMMIT");
        return await answer;
      } finally {
        await db.query("ROLLBACK");
        db.release();
      }
    }

    it("a list has nothing that came after its collection was closed", async () => {
      const place = await collection(rt, owner.id, { visibility: "public" });
      const secret = await item(owner.session, owner.personal);
      const answer = await whileItWaits("Version", () => call({}, "GET", "/items", { query: { collection: place } }), [
        `UPDATE "Collection" SET "visibility" = 'private' WHERE "id" = '${place}'`,
        `UPDATE "Item" SET "collectionId" = '${place}' WHERE "id" = '${secret.id}'`,
      ]);
      expect([answer.status, answer.body.data]).toEqual([200, []]);
      expect((await call({}, "GET", "/items", { query: { collection: place } })).error).toBe("not_found");
    });

    it("a collection that was never open is not seen while two switches change", async () => {
      const place = await collection(rt, owner.id, { visibility: "public", name: "Never open" });
      await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: false } });
      const answer = await whileItWaits("User", () => call({}, "GET", `/collections/${place}`), [
        `UPDATE "Collection" SET "visibility" = 'private' WHERE "id" = '${place}'`,
        `UPDATE "User" SET "canPublish" = true WHERE "id" = '${owner.id}'`,
      ]);
      expect(answer.error).toBe("not_found");
    });

    type Read = (who: Who, at: { id: string; place: string; login: string }) => Promise<unknown>;
    const page = { limit: 50 };
    /** What a read link may ask too. */
    const READS: Record<string, Read> = {
      getMe: (who) => getMe(rt, who),
      getCollection: (who, { place }) => getCollection(rt, who, place),
      listItems: (who, { place }) => listItems(rt, who, { collection: place, sort: "name" }, page),
      getItem: (who, { id }) => getItem(rt, who, id),
      downloadItem: (who, { id }) => downloadItem(rt, who, id),
      // Two reads of the pages
      findItem: (who, { id }) => findItem(rt, who, id),
      withoutPlace: (who, { place }) => withoutPlace(rt, who, place),
    };
    const OWN: Record<string, Read> = {
      ...READS,
      listCollections: (who) => listCollections(rt, who, page),
      listTokens: (who) => listTokens(rt, who, false, page),
      reviewItem: (who, { id }) => reviewItem(rt, who, id),
      listVersions: (who, { id }) => listVersions(rt, who, id, page),
      getVersion: (who, { id }) => getVersion(rt, who, id, 1),
      downloadVersion: (who, { id }) => downloadVersion(rt, who, id, 1),
      getCliLogin: (who, { login }) => getCliLogin(rt, who, login),
      exportMe: (who) => new Response(exportMe(rt, who, "all")).arrayBuffer(),
    };
    const ADMIN: Record<string, Read> = { listUsers: (who) => listUsers(rt, who, undefined, page), getSettings: (who) => getSettings(rt, who) };
    const things = async () => {
      const place = await collection(rt, owner.id);
      return { place, id: (await item(owner.session, place)).id, login: (await startLogin()).loginId };
    };

    it.each(Object.entries({ ...OWN, ...ADMIN }))("%s: not for a session that ended meanwhile", async (_name, read) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const at = await things();
      const who = await whoIs(await signIn(rt, owner.id));
      await read(who, at);
      await rt.db.session.delete({ where: { id: (who as { id: string }).id } });
      await expect(read(who, at)).rejects.toMatchObject({ code: "invalid_credential" });
      log.mockRestore();
    });

    it.each(Object.entries(READS))("%s: not for a read link that was revoked meanwhile", async (_name, read) => {
      const at = await things();
      const link = await token(rt, owner.id, "read_link", at.place);
      const who = await whoIs(link);
      await read(who, at);
      await rt.db.apiToken.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
      await expect(read(who, at)).rejects.toMatchObject({ code: "invalid_credential" });
    });

    it.each(Object.entries(ADMIN))("%s: not for an account that is no admin any more", async (_name, read) => {
      const who = await whoIs(owner.session);
      await read(who, { id: "", place: "", login: "" });
      await rt.db.user.update({ where: { id: owner.id }, data: { role: "user" } });
      await expect(read(who, { id: "", place: "", login: "" })).rejects.toMatchObject({ code: "not_found" });
    });
  });

  it.each([
    ["PATCH", "/me", { name: "Changed" }, async () => (await rt.db.user.findUniqueOrThrow({ where: { id: owner.id } })).name, "Someone"],
    ["PATCH", "/admin/settings", { signupOpen: false }, async () => (await rt.db.instance.findFirstOrThrow()).signupOpen, true],
  ] as const)("%s %s keeps nothing when its answer cannot be made", async (method, path, json, read, before) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await rt.db.instance.updateMany({ data: { signupOpen: true } });
    // The answer counts the stored bytes
    const rename = (from: string, to: string) => withClient(urlOf("waiting"), (db) => db.query(`ALTER TABLE "${from}" RENAME TO "${to}"`));
    await rename("Version", "Version_away");
    try {
      expect((await call(owner.session, method, path, { json })).error).toBe("internal");
    } finally {
      await rename("Version_away", "Version");
      log.mockRestore();
    }
    expect(await read()).toBe(before);
  });
});

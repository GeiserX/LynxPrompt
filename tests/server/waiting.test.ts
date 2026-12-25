// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeZip } from "../../packages/core/src";
import { sha256, whoAsks } from "@/server/access";
import { getVersion, listVersions, saveVersion } from "@/server/items";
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

  describe("a history that is read while a version is saved", () => {
    /** The runtime, where `work` runs after the first query of a request. */
    function between(work: () => Promise<unknown>): Runtime {
      let first = true;
      const db = new Proxy(rt.db, {
        get(target, key) {
          const real = Reflect.get(target, key) as any;
          if (key !== "$queryRaw") return typeof real === "function" ? real.bind(target) : real;
          return async (...args: unknown[]) => {
            const rows = await real.apply(target, args);
            if (first) { first = false; await work(); }
            return rows;
          };
        },
      });
      return { ...rt, db };
    }

    it("names the version current that is", async () => {
      const { id } = await item(owner.session, owner.personal, writeZip([file("a.md", "0")]), "instructions");
      const who = await whoAsks(rt.db, request(owner.session, "GET", "/"));
      const save = (number: number) => () =>
        saveVersion(rt, who, id, { baseVersion: number, baseCollectionId: owner.personal, deleted: [], publicReviewed: false }, writeZip([file("a.md", `${number}`)]));
      const list = await listVersions(between(save(1)), who, id, { limit: 50 });
      expect(list.data.map((v) => [v.number, v.current])).toEqual([[2, true], [1, false]]);
      expect(await getVersion(between(save(2)), who, id, 2)).toMatchObject({ number: 2, current: false });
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

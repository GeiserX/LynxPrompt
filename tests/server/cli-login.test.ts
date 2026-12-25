// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import spec from "../../spec/changes.json";
import { LIMITS } from "../../packages/core/src";
import { tidyUp } from "@/server/cli-logins";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { call, collection, endWorld, person, signIn, world, type Answer, type Person } from "./world";

const verifier = "verifier-".padEnd(43, "0");
const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
const NONE = {};
type Login = { id: string; code: string; place: string };

describe.runIf(base)("the CLI login", () => {
  let rt: Runtime;
  let owner: Person;
  beforeAll(async () => {
    rt = await world("cli");
  }, 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);
  beforeEach(async () => {
    owner = await person(rt);
  });

  const start = (more: object = {}) =>
    call(NONE, "POST", "/cli/logins", { json: { codeChallenge, machine: "laptop", role: "write", scope: "all", expiresInDays: 30, ...more } });
  const approve = (login: Login, code = login.code, more: object = {}, as = owner.session) =>
    call(as, "POST", `/cli/logins/${login.id}/approve`, { json: { code, role: "write", scope: "collection", collectionId: login.place, expiresInDays: 30, ...more } });
  const collect = (login: Login, codeVerifier = verifier) => call(NONE, "POST", `/cli/logins/${login.id}/token`, { json: { codeVerifier } });
  const wrong = (code: string) => (code.startsWith("A") ? "B" : "A") + code.slice(1);
  const row = (login: Login) => rt.db.cliSession.findUnique({ where: { id: login.id }, include: { apiToken: true } });
  const passTime = (login: Login) => rt.db.cliSession.update({ where: { id: login.id }, data: { createdAt: new Date(Date.now() - 700_000), expiresAt: new Date(Date.now() - 1000) } });
  const byName = (a: Answer) => (a.status < 300 ? `${a.status}` : a.status === 404 ? "404" : a.status === 410 ? `410 ${a.body.details.reason}` : `${a.status} ${a.error}`);

  /** A login in a state, made only with what a person or terminal can do. */
  async function inState(state: string): Promise<Login> {
    const place = await collection(rt, owner.id);
    const { body } = await start({ scope: "collection", collectionId: place });
    const login = { id: body.loginId, code: body.code, place };
    const make: Record<string, () => Promise<unknown>> = {
      pending: async () => {},
      approved: () => approve(login),
      denied: () => call(owner.session, "POST", `/cli/logins/${login.id}/deny`),
      collected: async () => { await approve(login); await collect(login); },
      locked: async () => { for (let i = 0; i < LIMITS.cliCodeWrongTries; i++) await approve(login, wrong(login.code)); },
      expired: async () => { await approve(login); await passTime(login); },
      gone: () => rt.db.cliSession.delete({ where: { id: login.id } }),
    };
    await make[state]();
    return login;
  }

  const events: Record<string, (login: Login) => Promise<Answer | null>> = {
    get: (l) => call(owner.session, "GET", `/cli/logins/${l.id}`),
    approve: (l) => approve(l),
    wrong_code: (l) => approve(l, wrong(l.code)),
    last_wrong_code: async (l) => {
      await rt.db.cliSession.updateMany({ where: { id: l.id, status: "pending" }, data: { wrongTries: LIMITS.cliCodeWrongTries - 1 } });
      return approve(l, wrong(l.code));
    },
    deny: (l) => call(owner.session, "POST", `/cli/logins/${l.id}/deny`),
    collect: (l) => collect(l),
    wrong_verifier: (l) => collect(l, "x".repeat(43)),
    sign_out: async () => { expect((await call(owner.session, "DELETE", "/me/sessions")).status).toBe(204); return null; },
    token_revoked: async (l) => {
      const { apiTokenId } = (await row(l)) ?? {};
      if (apiTokenId) expect((await call(owner.session, "DELETE", `/tokens/${apiTokenId}`)).status).toBe(204);
      return null;
    },
    collection_deleted: async (l) => {
      const { updatedAt } = await rt.db.collection.findUniqueOrThrow({ where: { id: l.place } });
      expect((await call(owner.session, "DELETE", `/collections/${l.place}`, { query: { baseUpdatedAt: updatedAt.toISOString() } })).status).toBe(204);
      return null;
    },
    account_deleted: async () => { expect((await call(owner.session, "POST", "/me/delete", { json: { confirm: owner.email } })).status).toBe(204); return null; },
    time_passes: async (l) => {
      if (await row(l)) await passTime(l);
      await tidyUp(rt.db);
      return null;
    },
  };

  async function stateOf(login: Login): Promise<string> {
    const now = await row(login);
    if (!now) return "gone";
    if (now.status === "denied" || now.status === "collected") return now.status;
    if (now.wrongTries >= LIMITS.cliCodeWrongTries) return "locked";
    return now.expiresAt <= new Date() ? "expired" : now.status;
  }

  describe.each(Object.keys(spec.cliLogin.states))("%s", (state) => {
    const row_ = (spec.cliLogin.states as Record<string, Record<string, { answer: string | null; next: string; revokes?: boolean }>>)[state];
    it.each(Object.entries(row_))("%s", async (event, { answer, next, revokes }) => {
      const login = await inState(state);
      const before = await row(login);
      const got = await events[event](login);
      expect(got && byName(got)).toBe(answer);
      expect(await stateOf(login)).toBe(next);
      const after = await row(login);
      if (revokes) {
        expect(before!.token).not.toBeNull();
        if (after) expect(after.token).toBeNull();
        const token = await rt.db.apiToken.findUnique({ where: { id: before!.apiTokenId! } });
        if (event === "account_deleted") expect(token).toBeNull();
        else expect(token!.revokedAt).not.toBeNull();
      }
    });
  });

  it("hands out a token that works from then on, and not before", async () => {
    const login = await inState("approved");
    // The terminal alone gets the secret, so the row is read here to know it early
    const { open } = await import("@/server/sealing");
    const secret = open(rt.keys, "CliSession.token", login.id, (await row(login))!.token!).toString("utf8");
    expect((await call({ bearer: secret }, "GET", "/me")).error).toBe("invalid_credential");
    const got = await collect(login);
    expect(got.body.secret).toBe(secret);
    expect(got.body.token).toMatchObject({ name: "laptop", role: "write", scope: "collection", collectionId: login.place });
    expect((await call({ bearer: secret }, "GET", "/me")).status).toBe(200);
  });

  it("stays approved when its token cannot be opened, so time ends the token too", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const login = await inState("approved");
    await rt.db.cliSession.update({ where: { id: login.id }, data: { token: new Uint8Array(60) } });
    for (let i = 0; i < 2; i++) expect(byName(await collect(login))).toBe("500 internal");
    log.mockRestore();
    expect((await row(login))!.status).toBe("approved");
    await passTime(login);
    await tidyUp(rt.db);
    expect((await row(login))!).toMatchObject({ token: null, apiToken: { revokedAt: expect.any(Date) } });
  });

  it("collects once, however many ask", async () => {
    const login = await inState("approved");
    const got = (await Promise.all(Array.from({ length: 6 }, () => collect(login)))).map(byName);
    expect(got.filter((a) => a === "200")).toHaveLength(1);
    expect(got.filter((a) => a === "410 collected")).toHaveLength(5);
  });

  it("is approved once, however many ask, by one account or by two", async () => {
    const other = await person(rt);
    for (const sessions of [[owner.session, owner.session, owner.session], [owner.session, other.session, owner.session, other.session]]) {
      const { body } = await start();
      const login = { id: body.loginId, code: body.code, place: "" };
      const got = await Promise.all(sessions.map((as) => approve(login, login.code, { scope: "all", collectionId: undefined }, as)));
      expect(got.map((a) => a.status).filter((s) => s === 204)).toHaveLength(1);
      expect(await rt.db.apiToken.count({ where: { cliSessions: { some: { id: login.id } } } })).toBe(1);
    }
    expect(await rt.db.apiToken.count({ where: { userId: { in: [owner.id, other.id] } } })).toBe(2);
  });

  it("counts every wrong code of requests that arrive together", async () => {
    const login = await inState("pending");
    const got = (await Promise.all(Array.from({ length: 12 }, () => approve(login, wrong(login.code))))).map(byName);
    expect(got.filter((a) => a === "422 wrong_code")).toHaveLength(LIMITS.cliCodeWrongTries - 1);
    expect(got.filter((a) => a === "410 too_many_tries")).toHaveLength(12 - LIMITS.cliCodeWrongTries + 1);
    expect(byName(await approve(login))).toBe("410 too_many_tries");
  });

  it("reads the code as a person types it", async () => {
    const login = await inState("pending");
    expect((await approve(login, ` ${login.code.slice(0, 4).toLowerCase()}-${login.code.slice(4)} `)).status).toBe(204);
  });

  it("may be narrowed and not widened", async () => {
    const place = await collection(rt, owner.id);
    const { body } = await start({ role: "read", scope: "collection", collectionId: place, expiresInDays: 30 });
    const login = { id: body.loginId, code: body.code, place };
    const fields = async (more: object) => (await approve(login, login.code, { role: "read", ...more })).body.details.fields.map((f: any) => f.field);
    expect(await fields({ role: "write" })).toEqual(["role"]);
    expect(await fields({ scope: "all", collectionId: undefined })).toEqual(["scope"]);
    expect(await fields({ collectionId: owner.personal })).toEqual(["collectionId"]);
    expect(await fields({ expiresInDays: 31 })).toEqual(["expiresInDays"]);
    // None of these cost a try
    expect((await row(login))!.wrongTries).toBe(0);
    expect((await approve(login, login.code, { role: "read", expiresInDays: 1, name: "mine" })).status).toBe(204);
    expect((await collect(login)).body.token.name).toBe("mine");
  });

  it("belongs to who decided about it", async () => {
    const other = await person(rt);
    for (const state of ["approved", "denied", "collected"]) {
      const login = await inState(state);
      expect((await call(other.session, "GET", `/cli/logins/${login.id}`)).status).toBe(404);
      expect((await call(other.session, "POST", `/cli/logins/${login.id}/deny`)).status).toBe(404);
      expect((await approve(login, login.code, {}, other.session)).status).toBe(404);
    }
  });

  it("shows where it comes from, and keeps the code out of the database and the answers", async () => {
    const login = await inState("pending");
    const { body } = await call(owner.session, "GET", `/cli/logins/${login.id}`);
    expect(body).toMatchObject({ machine: "laptop", address: "192.0.2.1", role: "write", status: "pending" });
    expect(JSON.stringify([body, await row(login)])).not.toContain(login.code);
  });

  it("shows the whole address, also of IPv6", async () => {
    const address = "2001:db8:1:2:3:4:5:6";
    const json = { codeChallenge, machine: "m", role: "read", scope: "all" };
    const { body: login } = await call({}, "POST", "/cli/logins", { json, headers: { "x-forwarded-for": address } });
    expect((await call(owner.session, "GET", `/cli/logins/${login.loginId}`)).body.address).toBe(address);
  });

  it("writes only from its own pages, or from a terminal", async () => {
    const json = { codeChallenge, machine: "m", role: "read", scope: "all" };
    const from = (origin: string | null) => call(NONE, "POST", "/cli/logins", { json, headers: { origin } });
    expect((await from(null)).status).toBe(201);
    expect((await from("http://localhost:3000")).status).toBe(201);
    for (const origin of ["https://example.com", "null", "http://localhost:3000/", "http://localhost"]) expect((await from(origin)).error, origin).toBe("origin_refused");
  });

  it("goes away after its time to explain", async () => {
    const login = await inState("denied");
    await rt.db.cliSession.update({ where: { id: login.id }, data: { createdAt: new Date(0), expiresAt: new Date(Date.now() - (LIMITS.cliLoginMinutes + 1) * 60_000) } });
    await signIn(rt, owner.id);
    await rt.db.session.updateMany({ where: { userId: owner.id }, data: { createdAt: new Date(0), expires: new Date(1) } });
    await tidyUp(rt.db);
    expect(await row(login)).toBeNull();
    expect(await rt.db.session.count({ where: { userId: owner.id } })).toBe(0);
  });
});

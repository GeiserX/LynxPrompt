// @vitest-environment node
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildZip } from "../../spec/archive-build.mjs";
import archive from "../../spec/archive.json";
import { LIMITS, type Limit } from "../../packages/core/src";
import { handle } from "@/server/api/handler";
import { OPERATIONS } from "@/server/api/operations";
import { forgetRates } from "@/server/rate";
import { useRuntime, type Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { api, call, checked, collection, endWorld, item, operations, ORIGIN, person, request, skill, world, type Answer, type Person } from "./world";

// What the server says about the form of a request, for every operation and
// every field of openapi.yaml.

const deref = (node: any): any => (node?.$ref ? deref(node.$ref.replace("#/", "").split("/").reduce((at: any, key: string) => at[key], api)) : node);

/** A value that a schema allows. */
function sample(node: any): any {
  const s = deref(node);
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  switch ([s.type].flat()[0]) {
    case "object": return Object.fromEntries((s.required ?? []).map((key: string) => [key, sample(s.properties[key])]));
    case "array": return s.minItems ? [sample(s.items)] : [];
    case "integer": return s.minimum ?? 1;
    case "boolean": return true;
    case "string":
      if (s.format === "date-time") return "2026-01-02T10:00:00.000Z";
      if (s.pattern?.includes("{43}") || s.pattern?.includes("43,")) return "a".repeat(43);
      return "abc";
  }
  throw new Error(`no sample for ${JSON.stringify(s)}`);
}

type Wrong = { what: string; value: any; field: string; reason: string; limit?: string };
/** Values that a schema does not allow, each with what the answer names. */
function wrongs(node: any, at: string): Wrong[] {
  const s = deref(node);
  const types = [s.type].flat();
  const out: Wrong[] = [];
  const add = (what: string, value: any, reason: string, limit?: string) => out.push({ what, value, field: at || "body", reason, ...(limit ? { limit } : {}) });
  const over = (key: string) => (typeof s[key] === "number" && s["x-limit"] ? s[key] + 1 : null);
  if (types[0] === "object") {
    add("a list", [], "type");
    const good = sample(s);
    const inner = (key: string) => (at ? `${at}.${key}` : key);
    for (const key of s.required ?? []) {
      const { [key]: _gone, ...rest } = good;
      out.push({ what: `no ${key}`, value: rest, field: inner(key), reason: "missing" });
    }
    out.push({ what: "one more key", value: { ...good, extra: 1 }, field: inner("extra"), reason: "unknown" });
    for (const [key, child] of Object.entries(s.properties)) {
      for (const w of wrongs(child, inner(key))) out.push({ ...w, what: `${key}: ${w.what}`, value: { ...good, [key]: w.value } });
    }
    return out;
  }
  if (types[0] === "array") {
    add("a text", "x", "type");
    if (s.minItems) add("nothing", [], "value");
    const many = over("maxItems");
    if (many) add("too many", Array(many).fill(sample(s.items)), "limit", s["x-limit"]);
    for (const w of wrongs(s.items, `${at}.0`)) out.push({ ...w, value: [w.value] });
    return out;
  }
  add("another type", types[0] === "string" || s.enum || s.const ? 5 : "x", "type");
  if (!types.includes("null")) add("null", null, "type");
  if (s.enum) add("another word", "else", "value");
  if (types[0] === "integer") {
    add("a fraction", 1.5, "type");
    if (s.minimum !== undefined) add("too small", s.minimum - 1, "value");
    if (over("maximum")) add("too large", over("maximum"), "limit", s["x-limit"]);
  }
  if (types[0] === "string") {
    const long = over("maxLength") ?? over("x-maxUtf8Bytes");
    // The folder of an item has its own error for a path that breaks a rule
    if (long && !at.endsWith("repositoryPath")) add("too long", "é".repeat(over("maxLength") ? long : long / 2 + 1), "limit", s["x-limit"]);
    if (s.pattern || s.format) add("a text that does not fit", "§", "value");
    if (s["x-limit"] && !s["x-maxUtf8Bytes"]) add("half a character", "a\ud800", "value");
    if (s["x-limit"] && !s["x-maxUtf8Bytes"]) add("a NUL", "a\0b", "value");
  }
  return out;
}

const bodyOf = (op: any) => {
  const content = op.requestBody?.content;
  if (!content) return null;
  const upload = Boolean(content["multipart/form-data"]);
  return { upload, schema: upload ? content["multipart/form-data"].schema.properties.meta : content["application/json"].schema };
};
const pathOf = (op: any) => op.path.replace(/\{number\}/g, "1").replace(/\{\w+\}/g, "unknown");
const queryOf = (op: any) => (op.parameters ?? []).filter((p: any) => p.in === "query");
const goodQuery = (op: any) => Object.fromEntries(queryOf(op).filter((p: any) => p.required).map((p: any) => [p.name, String(sample(p.schema))]));
const good = (op: any) => {
  const body = bodyOf(op);
  const query = goodQuery(op);
  if (!body) return { query };
  return body.upload ? { query, meta: sample(body.schema), archive: skill() } : { query, json: sample(body.schema) };
};
const named = operations.map((op) => [op.operationId, op] as const);
const fieldsOf = (a: Answer) => a.body?.details?.fields as { field: string; reason: string; limit?: string }[];

it("has exactly the operations of openapi.yaml", () => {
  const theirs = operations.map((op) => {
    const body = bodyOf(op);
    const anonymous = op.security.some((s: object) => !Object.keys(s).length);
    return { id: op.operationId, at: `${op.method} ${op.path}`, anonymous, body: Boolean(body), upload: body?.upload ?? false };
  });
  const ours = OPERATIONS.map((op) => ({ id: op.id, at: `${op.method} ${op.path}`, anonymous: op.anonymous ?? false, body: Boolean(op.body), upload: op.upload ?? false }));
  const sorted = (list: { id: string }[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
  expect(sorted(ours)).toEqual(sorted(theirs));
});

describe.runIf(base)("the form of a request", () => {
  let rt: Runtime;
  let who: Person;
  beforeAll(async () => {
    rt = await world("requests");
    who = await person(rt, { role: "admin", canPublish: true });
  }, 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);

  // These two would end the session of all others
  const ends = ["deleteMe", "signOutEverywhere"];

  it.each(named)("%s names what is wrong with its body", async (id, op) => {
    const body = bodyOf(op);
    if (!ends.includes(id)) expect((await call(who.session, op.method, pathOf(op), good(op))).error, "the sample itself").not.toBe("invalid_request");
    if (!body) return;
    // A token of scope `all` names no collection, and a skill has no folder: those fields have their own tests
    const alone = wrongs(body.schema, body.upload ? "meta" : "").filter((w) => !/^(collectionId|meta\.repositoryPath)$/.test(w.field) || w.what.startsWith("no "));
    expect(alone.length).toBeGreaterThan(2);
    for (const w of alone) {
      const { query } = good(op);
      const answer = await call(who.session, op.method, pathOf(op), body.upload ? { query, meta: w.value, archive: skill() } : { query, json: w.value });
      expect(answer.error, `${w.what} ${JSON.stringify(answer.body)?.slice(0, 300)}`).toBe("invalid_request");
      const { field, reason, limit } = w;
      expect(fieldsOf(answer), w.what).toContainEqual({ field, reason, ...(limit ? { limit } : {}) });
    }
  });

  it.each(named)("%s refuses a query that it does not know", async (_id, op) => {
    const ask = good(op);
    const more = async (query: Record<string, string>) => call(who.session, op.method, pathOf(op), { ...ask, query });
    expect(fieldsOf(await more({ ...ask.query, extra: "1" }))).toEqual([{ field: "extra", reason: "unknown" }]);
    for (const p of queryOf(op)) {
      const { [p.name]: _gone, ...rest } = ask.query;
      if (p.required) expect(fieldsOf(await more(rest))).toEqual([{ field: p.name, reason: "missing" }]);
      const s = deref(p.schema);
      const bad = s.type === "integer" || s.type === "boolean" ? [["x", "type"]] : s.enum || s.pattern || s.format ? [["§", "value"]] : [];
      if (s.type === "integer") bad.push(["0", "value"]);
      for (const [value, reason] of bad) expect(fieldsOf(await more({ ...rest, [p.name]: value })), `${p.name}=${value}`).toEqual([{ field: p.name, reason }]);
      const long = s.maxLength ? "a".repeat(s.maxLength + 1) : s.maximum ? `${s.maximum + 1}` : null;
      if (long) expect(fieldsOf(await more({ ...rest, [p.name]: long }))).toEqual([{ field: p.name, reason: "limit", limit: s["x-limit"] }]);
    }
  });

  it("refuses a query key that comes twice, and a cursor of another list", async () => {
    const twice = await checked("GET", "/items", await handle(new Request(`${ORIGIN}/api/v2/items?kind=skill&kind=agent`, { headers: { cookie: `next-auth.session-token=${who.session.cookie}` } })));
    expect(fieldsOf(twice)).toEqual([{ field: "kind", reason: "value" }]);
    for (let i = 0; i < 2; i++) await item(who.session, who.personal);
    const { nextCursor } = (await call(who.session, "GET", "/items", { query: { limit: "1" } })).body;
    expect((await call(who.session, "GET", "/items", { query: { limit: "1", cursor: nextCursor } })).body.data).toHaveLength(1);
    const forge = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const [name] = JSON.parse(Buffer.from(nextCursor, "base64url").toString());
    for (const cursor of ["x", "", forge([]), forge([name]), forge([name, 5, "a"]), forge([name, "2026-99-99T99:99:99.999Z", "a"]), forge([name, "2026-01-01T00:00:00.000Z", "a\0"])]) {
      expect(fieldsOf(await call(who.session, "GET", "/items", { query: { cursor } })), cursor).toEqual([{ field: "cursor", reason: "value" }]);
    }
    expect(fieldsOf(await call(who.session, "GET", "/items", { query: { cursor: nextCursor, sort: "name" } }))).toEqual([{ field: "cursor", reason: "value" }]);
  });

  it.each(named)("%s asks for a sign-in before it looks at the request", async (_id, op) => {
    const answer = await call({}, op.method, pathOf(op), { headers: { origin: null } });
    const anonymous = op.security.some((s: object) => !Object.keys(s).length);
    if (anonymous) expect(answer.error).not.toBe("invalid_credential");
    else expect(answer.error).toBe("sign_in_required");
  });

  it.each(named.filter(([, op]) => op.method !== "GET"))("%s takes a write of a browser only from its own pages", async (_id, op) => {
    for (const origin of [null, "https://example.com", `${ORIGIN}.example.com`, "http://localhost:3001", "https://localhost:3000", "null", ""]) {
      const answer = await call(who.session, op.method, pathOf(op), { headers: { origin } });
      const terminal = origin === null && ["startCliLogin", "collectCliLogin"].includes(op.operationId);
      expect(answer.error, String(origin)).toBe(terminal ? "unsupported_media_type" : "origin_refused");
    }
  });

  it("knows its addresses and methods", async () => {
    const all = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];
    for (const path of new Set(operations.map((op) => op.path))) {
      const mine = operations.filter((op) => op.path === path).map((op) => op.method);
      for (const method of all.filter((m) => !mine.includes(m))) {
        const answer = await handle(request(who.session, method, path.replace(/\{\w+\}/g, "1")));
        expect(answer.status, `${method} ${path}`).toBe(405);
        expect(answer.headers.get("allow")!.split(", ").sort()).toEqual(mine.sort());
      }
    }
    for (const path of ["", "/", "/nothing", "/items/", "/items/a/b/c", "/items//archive"]) {
      const answer = await call(who.session, "GET", path);
      expect([answer.status, answer.body], path).toEqual([404, { error: "not_found", message: "Not found." }]);
    }
    expect(fieldsOf(await call(who.session, "GET", "/items/%20"))).toEqual([{ field: "itemId", reason: "value" }]);
    expect(fieldsOf(await call(who.session, "GET", "/items/a/versions/x"))).toEqual([{ field: "number", reason: "type" }]);
    expect((await call(who.session, "GET", `/items/${(await item(who.session, who.personal)).id}/versions/99999999999`)).error).toBe("not_found");
  });

  it.each(named.filter(([, op]) => op.requestBody))("%s takes only its own content type", async (_id, op) => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", bodyOf(op)!.upload ? "application/json" : "multipart/form-data; boundary=x"]) {
      expect((await call(who.session, op.method, pathOf(op), { query: goodQuery(op), json: {}, headers: { "content-type": type } })).error, type).toBe("unsupported_media_type");
    }
  });

  it("says when a body cannot be read", async () => {
    const send = async (type: string, body: BodyInit) => {
      const cookie = `next-auth.session-token=${who.session.cookie}`;
      return checked("POST", "/items", await handle(new Request(`${ORIGIN}/api/v2/items`, { method: "POST", body, headers: { cookie, origin: ORIGIN, ...(type ? { "content-type": type } : {}) } })));
    };
    expect(fieldsOf(await send("multipart/form-data; boundary=x", "no parts"))).toEqual([{ field: "body", reason: "value" }]);
    const form = (parts: [string, string][]) => { const f = new FormData(); for (const [k, v] of parts) f.append(k, v); return f; };
    const meta = JSON.stringify({ collectionId: who.personal, kind: "skill" });
    expect(fieldsOf(await send("", form([["meta", "{"]])))).toEqual([{ field: "meta", reason: "value" }]);
    expect(fieldsOf(await send("", form([["archive", "x"]])))).toEqual([{ field: "meta", reason: "missing" }]);
    expect(fieldsOf(await send("", form([["meta", meta]])))).toEqual([{ field: "archive", reason: "missing" }]);
    expect(fieldsOf(await send("", form([["meta", meta], ["meta", meta], ["archive", "x"], ["more", "x"]])))).toEqual([{ field: "meta", reason: "value" }, { field: "more", reason: "unknown" }]);
    expect((await send("", form([["meta", meta], ["archive", "x"]]))).error).toBe("archive_refused");
    const json = await checked("PATCH", "/me", await handle(new Request(`${ORIGIN}/api/v2/me`, { method: "PATCH", body: '{"name":', headers: { cookie: `next-auth.session-token=${who.session.cookie}`, origin: ORIGIN, "content-type": "application/json" } })));
    expect(fieldsOf(json)).toEqual([{ field: "body", reason: "value" }]);
  });

  it("keeps the rules between fields", async () => {
    const fields = async (method: string, path: string, ask: object) => fieldsOf(await call(who.session, method, path, ask));
    expect(await fields("POST", "/items/x/versions", { meta: { baseVersion: 1, baseCollectionId: "a" } })).toEqual([{ field: "archive", reason: "missing" }]);
    const same = { itemId: "a", baseVersion: 1, baseCollectionId: "b" };
    expect(await fields("POST", "/items/move", { json: { items: [same, same], toCollectionId: "c" } })).toEqual([{ field: "items.1.itemId", reason: "value" }]);
    expect(await fields("POST", "/tokens", { json: { name: "n", role: "read", scope: "collection" } })).toEqual([{ field: "collectionId", reason: "missing" }]);
    expect(await fields("POST", "/tokens", { json: { name: "n", role: "read", scope: "all", collectionId: "a" } })).toEqual([{ field: "collectionId", reason: "value" }]);
    expect(await fields("POST", "/items", { meta: { collectionId: who.personal, kind: "skill", repositoryPath: null }, archive: skill() })).toEqual([{ field: "meta.repositoryPath", reason: "value" }]);
  });

  describe("archive.json over the API", () => {
    it.each((archive.cases as any[]).filter((c) => c.kind || c.expect.error).map((c) => [c.name, c] as const))("%s", async (_name, c) => {
      const zip: Buffer = c.bytesHex ? Buffer.from(c.bytesHex, "hex") : buildZip(c.recipe);
      const place = await collection(rt, who.id);
      const ask = async () => {
        if (c.use === "create") return call(who.session, "POST", "/items", { meta: { collectionId: place, kind: c.kind ?? "skill" }, archive: zip });
        const { id } = await item(who.session, place);
        return call(who.session, "POST", `/items/${id}/versions`, { meta: { baseVersion: 1, baseCollectionId: place }, archive: zip });
      };
      const answer = await ask();
      if (c.expect.error) return expect({ error: answer.error, details: answer.body.details }).toEqual({ error: c.expect.error, details: c.expect.details });
      expect(answer.error).toBeUndefined();
      if (c.expect.files) expect(answer.body.manifest.files.map(({ path, executable }: any) => ({ path, executable }))).toEqual(c.expect.files);
    });
  });

  describe("over HTTP", () => {
    let server: Server;
    let port: number;
    let bytesRead = 0;
    beforeAll(async () => {
      server = createServer(async (req, res) => {
        const body = Readable.toWeb(req.on("data", (d) => (bytesRead += d.length))) as ReadableStream;
        const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]));
        const answer = await handle(new Request(`http://localhost${req.url}`, { method: req.method, headers, body, duplex: "half" } as RequestInit));
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise((done) => server.close(done)));

    const send = (headers: Record<string, string>, bytes: number, slow = false) =>
      new Promise<{ status: number; body: any }>((done, fail) => {
        const all = { cookie: `next-auth.session-token=${who.session.cookie}`, origin: ORIGIN, "content-type": "application/json", ...headers };
        const req = httpRequest({ port, host: "127.0.0.1", method: "PATCH", path: "/api/v2/me", headers: all }, (res) => {
          let text = "";
          res.on("data", (d) => (text += d));
          res.on("end", () => done({ status: res.statusCode!, body: JSON.parse(text) }));
        });
        req.on("error", fail);
        const chunk = Buffer.alloc(64 * 1024, 32);
        const write = (left: number): void => {
          if (left <= 0) return void req.end();
          if (req.write(left < chunk.length ? chunk.subarray(0, left) : chunk) && !slow) setImmediate(write, left - chunk.length);
          else req.once("drain", () => write(left - chunk.length));
        };
        write(bytes);
      });

    it("stops at the limit, whether the size was announced or not", async () => {
      const over = LIMITS.requestBytes + 1;
      const details = { limit: "requestBytes" satisfies Limit, max: LIMITS.requestBytes };
      for (const headers of [{ "content-length": `${over}` }, { "transfer-encoding": "chunked" }] as Record<string, string>[]) {
        const answer = await send(headers, over);
        expect(answer).toMatchObject({ status: 413, body: { error: "request_too_large", details } });
      }
      // Exactly the limit is read whole: spaces are no JSON
      expect(await send({ "transfer-encoding": "chunked" }, LIMITS.requestBytes)).toMatchObject({ status: 422, body: { error: "invalid_request" } });
      expect(bytesRead).toBeGreaterThan(LIMITS.requestBytes);
    });

    it("answers before a long body ends", async () => {
      let sent = 0;
      const body = new ReadableStream({ pull(c) { sent += 1_000_000; if (sent > 60_000_000) c.close(); else c.enqueue(new Uint8Array(1_000_000)); } });
      const headers = { cookie: `next-auth.session-token=${who.session.cookie}`, origin: ORIGIN, "content-type": "application/json" };
      const answer = await handle(new Request(`${ORIGIN}/api/v2/me`, { method: "PATCH", headers, body, duplex: "half" } as RequestInit));
      expect(answer.status).toBe(413);
      expect(sent).toBeLessThan(60_000_000);
    });
  });

  it("limits the requests of an account and of an address", async () => {
    forgetRates();
    const tries = async (n: number, ...args: Parameters<typeof request>) => {
      const seen: number[] = [];
      for (let i = 0; i < n; i++) seen.push((await handle(request(...args))).status);
      return seen;
    };
    try {
      const max = LIMITS.requestsPerMinute;
      expect(new Set(await tries(max, {}, "GET", "/me"))).toEqual(new Set([401]));
      const over = await handle(request({}, "GET", "/me"));
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
      // An account is counted apart, and so is another address
      expect(await tries(1, who.session, "GET", "/me")).toEqual([200]);
      expect(await tries(1, {}, "GET", "/me", { headers: { "x-forwarded-for": "192.0.2.2" } })).toEqual([401]);
      // Guessing a credential counts too
      expect(await tries(1, { bearer: "lp_no" }, "GET", "/me")).toEqual([429]);
      const start = { json: { codeChallenge: "a".repeat(43), machine: "m", role: "read", scope: "all" }, headers: { "x-forwarded-for": "192.0.2.3" } };
      expect(await tries(LIMITS.cliLoginsPerMinute + 1, {}, "POST", "/cli/logins", start)).toEqual([...Array(LIMITS.cliLoginsPerMinute).fill(201), 429]);
    } finally {
      forgetRates();
    }
  }, 60_000);

  it("tells nobody what failed inside, and logs no content", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const secret = "a-text-that-stays-here";
      const place = await collection(rt, who.id);
      const { id } = await item(who.session, place, skill(secret));
      await rt.db.$executeRaw`UPDATE "Version" SET "archive" = set_byte("archive", 40, get_byte("archive", 40) # 1) WHERE "itemId" = ${id}`;
      const answer = await call(who.session, "GET", `/items/${id}/archive`);
      expect(answer.body).toEqual({ error: "internal", message: "The server failed. Nothing was saved." });
      const { id: versionId } = await rt.db.version.findFirstOrThrow({ where: { itemId: id } });
      expect(log.mock.calls).toEqual([[`[lynxprompt] GET failed SealError Version.archive ${versionId}`]]);

      log.mockClear();
      useRuntime({ ...rt, db: { session: { findUnique: async () => { throw Object.assign(new Error(`row ${secret} ${who.email}`), { code: "P1001" }); } } } as unknown as Runtime["db"] });
      expect((await call(who.session, "GET", "/me")).error).toBe("internal");
      expect(log.mock.calls).toEqual([["[lynxprompt] GET failed Error P1001"]]);
    } finally {
      useRuntime(rt);
      log.mockRestore();
    }
  });

  it("answers 503 while the server is not ready", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("DATA_ENCRYPTION_KEY", "");
    useRuntime(undefined);
    try {
      expect((await call({}, "GET", "/public/items")).error).toBe("unavailable");
      expect(log).toHaveBeenCalledWith("[lynxprompt] not ready KeyError");
    } finally {
      vi.unstubAllEnvs();
      useRuntime(rt);
      log.mockRestore();
    }
  });
});

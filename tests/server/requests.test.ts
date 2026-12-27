// @vitest-environment node
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildZip } from "../../spec/archive-build.mjs";
import archive from "../../spec/archive.json";
import { LIMITS, manifestOf, readZip, writeZip, type Limit } from "../../packages/core/src";
import { handle } from "@/server/api/handler";
import { readQuery } from "@/server/api/input";
import { OPERATIONS } from "@/server/api/operations";
import { forgetRates } from "@/server/rate";
import { useRuntime, type Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { asPage, api, call, checked, collection, endWorld, file, item, operations, ORIGIN, person, request, skill, token, until, world, type Answer, type As, type Person, times } from "./world";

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
  const ours = OPERATIONS.map((op) => ({ id: op.id, at: `${op.method} ${op.path}`, anonymous: op.anonymous ?? false, body: Boolean(op.body), upload: Boolean(op.upload) }));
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

  it.each(named.filter(([, op]) => op.security.some((s: object) => "session" in s)))("%s: is refused when the page was made for another account, before anything else", async (_id, op) => {
    const [alice, bob] = [await person(rt), await person(rt)];
    expect(op.parameters).toContainEqual({ $ref: "#/components/parameters/ForAccount" });
    const ask = (as: As, account: string, more = {}) => call(as, op.method, pathOf(op), { ...good(op), ...more, headers: { "x-for-account": account } });
    expect((await ask(bob.session, alice.id)).error).toBe("other_account");
    // Also when the rest is wrong, and for a read link, which stands for nobody
    if (bodyOf(op)) expect((await ask(bob.session, alice.id, { json: 5, meta: undefined, archive: undefined })).error).toBe("other_account");
    expect((await ask(await token(rt, alice.id, "read_link", alice.personal), alice.id)).error).toBe("other_account");
    expect((await ask({}, alice.id)).error).toBe("invalid_credential");
    expect((await call(bob.session, "GET", "/me", { headers: { "x-for-account": bob.id } })).status).toBe(200);
    expect((await ask(alice.session, alice.id)).error).not.toBe("other_account");
  });

  // A plain link sends no header, so these two take it in the address
  const linked = ["exportMe", "downloadItem"];
  it.each(named.filter(([id, op]) => op.security.some((s: object) => "session" in s) && (op.method !== "GET" || linked.includes(id))))("%s: a session has to say for which account", async (id, op) => {
    const { session } = await person(rt);
    const answer = await call(session, op.method, pathOf(op), { ...good(op), headers: { "x-for-account": null } });
    expect([answer.error, fieldsOf(answer)]).toEqual(["invalid_request", [{ field: linked.includes(id) ? "forAccount" : "X-For-Account", reason: "missing" }]]);
    // A page from before the sign-in
    expect((await call(session, op.method, pathOf(op), { ...good(op), headers: { "x-for-account": "nobody" } })).error).toBe("other_account");
  });
  it("a download takes the account from its address, and then it is compared like the header", async () => {
    const [alice, bob] = [await person(rt), await person(rt, { canPublish: true })];
    const place = await collection(rt, bob.id, { visibility: "public" });
    const { body: { id } } = await call(bob.session, "POST", "/items", { meta: { collectionId: place, kind: "skill", publicReviewed: true }, archive: skill() });
    for (const path of ["/me/export", `/items/${id}/archive`]) {
      const ask = (as: As, forAccount?: string, header: string | null = null) => call(as, "GET", path, { query: forAccount === undefined ? {} : { forAccount }, headers: { "x-for-account": header } });
      expect((await ask(bob.session, bob.id)).status).toBe(200);
      for (const [query, header] of [[alice.id, null], ["nobody", null], [alice.id, bob.id], [bob.id, alice.id]]) expect((await ask(bob.session, query!, header)).error, `${path} ${query} ${header}`).toBe("other_account");
      expect((await ask({}, bob.id)).error).toBe("invalid_credential");
      const reader = await token(rt, bob.id, "write");
      if (path !== "/me/export") for (const as of [reader, {}]) expect((await ask(as)).status).toBe(200);
    }
    expect((await call({}, "GET", `/items/${id}/archive`, { query: { forAccount: "nobody" } })).status).toBe(200);
    // Nowhere else, and the header alone is enough
    expect((await call(bob.session, "GET", "/me", { query: { forAccount: bob.id } })).error).toBe("invalid_request");
    expect((await call(bob.session, "GET", "/me/export")).status).toBe(200);
  });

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
    for (const cursor of ["x", "", forge([]), forge([name]), forge([name, 5, "a"]), forge([name, "2026-99-99T99:99:99.999Z", "a"]), forge([name, "2026-01-01T00:00:00.000Z", "a\0"]), forge([name, "2026-02-31T00:00:00.000Z", "a"]), forge([name, "0000-01-01T00:00:00.000Z", "a"])]) {
      expect(fieldsOf(await call(who.session, "GET", "/items", { query: { cursor } })), cursor).toEqual([{ field: "cursor", reason: "value" }]);
    }
    expect(fieldsOf(await call(who.session, "GET", "/items", { query: { cursor: nextCursor, sort: "name" } }))).toEqual([{ field: "cursor", reason: "value" }]);
  });

  it("reads many query keys in one go", () => {
    const [none, many] = [z.strictObject({}), Array.from({ length: 30_000 }, (_, i) => `k${i}`)];
    const from = performance.now();
    expect(() => readQuery(none, new URLSearchParams(many.join("&")))).toThrow("invalid_request");
    expect(() => readQuery(none, new URLSearchParams("a&".repeat(30_000)))).toThrow("invalid_request");
    // About 0.1 s. To look for every key in all the others takes 100 times as long
    expect(performance.now() - from).toBeLessThan(3000);
  }, 120_000);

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
      return checked("POST", "/items", await handle(new Request(`${ORIGIN}/api/v2/items`, { method: "POST", body, headers: { ...asPage(who.session), origin: ORIGIN, ...(type ? { "content-type": type } : {}) } })));
    };
    expect(fieldsOf(await send("multipart/form-data; boundary=x", "no parts"))).toEqual([{ field: "body", reason: "value" }]);
    const form = (parts: [string, string][]) => { const f = new FormData(); for (const [k, v] of parts) f.append(k, v); return f; };
    const meta = JSON.stringify({ collectionId: who.personal, kind: "skill" });
    expect(fieldsOf(await send("", form([["meta", "{"]])))).toEqual([{ field: "meta", reason: "value" }, { field: "archive", reason: "missing" }]);
    expect(fieldsOf(await send("", form([["archive", "x"]])))).toEqual([{ field: "meta", reason: "missing" }]);
    expect(fieldsOf(await send("", form([["meta", meta]])))).toEqual([{ field: "archive", reason: "missing" }]);
    expect(fieldsOf(await send("", form([["meta", meta], ["meta", meta], ["archive", "x"], ["more", "x"]])))).toEqual([{ field: "meta", reason: "value" }, { field: "more", reason: "unknown" }]);
    expect((await send("", form([["meta", meta], ["archive", "x"]]))).error).toBe("archive_refused");
    const json = await checked("PATCH", "/me", await handle(new Request(`${ORIGIN}/api/v2/me`, { method: "PATCH", body: '{"name":', headers: { ...asPage(who.session), origin: ORIGIN, "content-type": "application/json" } })));
    expect(fieldsOf(json)).toEqual([{ field: "body", reason: "value" }]);
  });

  it("takes the parts of an upload with or without a file name, byte by byte", async () => {
    // Stored, not packed, so these bytes stand in the zip as they are
    const hard = file("hard.bin", Buffer.concat([Buffer.from("\r\n--boundar\r\n\r\n--\r\n"), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]));
    const wire = (meta: object, archive: Uint8Array, names: [string, string], more = "") =>
      Buffer.concat([
        Buffer.from(`--boundary\r\nContent-Disposition: form-data; ${names[0]}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(meta)}\r\n--boundary${more}\r\ncontent-type: application/zip\r\ncontent-disposition:form-data; ${names[1]}\r\n\r\n`),
        archive, Buffer.from("\r\n--boundary--\r\n"),
      ]);
    const send = (path: string, body: Buffer, type = "multipart/form-data; boundary=boundary") =>
      handle(new Request(`${ORIGIN}/api/v2${path}`, { method: "POST", body: new Uint8Array(body), headers: { ...asPage(who.session), origin: ORIGIN, "content-type": type } }));
    const shapes: [[string, string], string?, string?][] = [
      [['name="meta"', 'name="archive"']],
      [["name=meta", "name=archive"], " \t", 'multipart/form-data; charset=utf-8; BOUNDARY="boundary"'],
      [['name="meta"; filename="blob"', 'filename="a; name=meta.zip"; name="archive"']],
    ];
    for (const [names, more, type] of shapes) {
      forgetRates();
      const made = await send("/items", wire({ collectionId: who.personal, kind: "skill" }, skill("tidy-notes", hard), names, more), type);
      const { id, manifest } = await made.json();
      expect(made.status, names[1]).toBe(201);
      expect(manifest).toEqual(manifestOf(readZip(skill("tidy-notes", hard), "create")));
      const saved = await send(`/items/${id}/versions`, wire({ baseVersion: 1, baseCollectionId: who.personal }, writeZip([file("a.bin", hard.data)]), names, more), type);
      expect(saved.status, names[1]).toBe(201);
    }
    const good = wire({ collectionId: who.personal, kind: "skill" }, skill(), ['name="meta"', 'name="archive"']);
    // What stands before the first boundary is skipped, also when it names one inside a line
    for (const before of ["\r\n", "for old programs\r\n", "a --boundary\r\n--boundar\r\n"]) {
      expect((await send("/items", Buffer.concat([Buffer.from(before), good]))).status, before).toBe(201);
    }
    expect((await send("/items", Buffer.concat([Buffer.from("no line end"), good]))).status).toBe(422);
    // No boundary is longer than 70 characters
    for (const [length, status] of [[70, 201], [71, 422]]) {
      const name = "b".repeat(length);
      const body = Buffer.from(good.toString("latin1").replaceAll("--boundary", `--${name}`), "latin1");
      expect((await send("/items", body, `multipart/form-data; boundary=${name}`)).status, `${length}`).toBe(status);
    }
    const broken = [good.subarray(2), good.subarray(0, good.length - 6), Buffer.from("--boundary--"), Buffer.from("--boundary\r\n\r\nx\r\n--boundary--"), Buffer.from(good.toString("latin1").replace("form-data", "attachment"), "latin1")];
    for (const body of broken) expect((await send("/items", body)).status).toBe(422);
    for (const type of ["multipart/form-data", "multipart/form-data; boundary=", "multipart/form-data; boundary=other"]) expect((await send("/items", good, type)).status).toBe(422);
  }, 30_000);

  describe("a body that does not end", () => {
    /** A body in pieces of 100 kB. It stops after `bytes`, without an end. Above 60 MB it ends: nobody should have read so far. */
    function endless(bytes: number) {
      const seen = { sent: 0, cancelled: false };
      const body = new ReadableStream({
        pull(c): Promise<void> | void {
          if (seen.sent >= bytes) return new Promise(() => {});
          if (seen.sent >= 60_000_000) return c.close();
          seen.sent += 100_000;
          c.enqueue(new Uint8Array(100_000));
        },
        cancel() { seen.cancelled = true; },
      });
      return { seen, body };
    }
    const send = (path: string, method: string, type: string, body: ReadableStream, { cookie, bearer }: As = who.session) => {
      const credential: Record<string, string> = cookie ? asPage({ cookie }) : { authorization: `Bearer ${bearer}` };
      return handle(new Request(`${ORIGIN}/api/v2${path}`, { method, body, duplex: "half", headers: { ...credential, origin: ORIGIN, "content-type": type } } as RequestInit));
    };
    const upload = (body: ReadableStream, as?: As) => send("/items", "POST", "multipart/form-data; boundary=x", body, as);
    const json = (body: ReadableStream) => send("/me", "PATCH", "application/json", body);
    beforeEach(() => {
      forgetRates();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      return () => vi.useRealTimers();
    });
    const soon = () => new Promise((done) => setImmediate(done));

    it.each([["jsonRequestBytes", json, "PATCH", "/me"], ["requestBytes", upload, "POST", "/items"]] as const)("is read up to %s, and a little more is dropped", async (limit, ask, method, path) => {
      const { seen, body } = endless(Infinity);
      const answer = await checked(method, path, await ask(body));
      expect([answer.status, answer.body.details, answer.headers.get("connection")]).toEqual([413, { limit, max: LIMITS[limit] }, "close"]);
      expect(seen.sent).toBeLessThan(LIMITS[limit] + 10_500_000);
    });

    it("keeps the connection when the rest is little, and closes it when the rest does not come", async () => {
      const little = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3_000_000)); c.close(); } });
      const kept = await json(little);
      expect([kept.status, kept.headers.get("connection")]).toEqual([413, null]);
      for (const [status, ask, bytes] of [[413, json, 600_000], [415, (body: ReadableStream) => send("/me", "PATCH", "text/plain", body), 100_000], [404, (body: ReadableStream) => send("/nothing", "POST", "application/json", body), 100_000]] as const) {
        const { seen, body } = endless(bytes);
        let answer: Response | undefined;
        void ask(body).then((a) => (answer = a));
        await until(() => seen.sent === bytes);
        await soon();
        vi.advanceTimersByTime(4_999);
        await soon();
        expect(answer).toBe(undefined);
        vi.advanceTimersByTime(1);
        await until(() => answer !== undefined);
        expect([answer!.status, answer!.headers.get("connection")]).toEqual([status, "close"]);
      }
    });

    it.each([["JSON", json, 30_000], ["an upload", upload, 120_000]] as const)("is given up after a time: %s", async (_what, ask, ms) => {
      const { seen, body } = endless(200_000);
      let status = 0;
      let connection: string | null = null;
      const answer = ask(body).then((a) => ([status, connection] = [a.status, a.headers.get("connection")]));
      await until(() => seen.sent === 200_000);
      vi.advanceTimersByTime(ms - 1);
      await soon();
      expect([status, seen.cancelled]).toEqual([0, false]);
      vi.advanceTimersByTime(1);
      await answer;
      expect([status, connection]).toEqual([422, "close"]);
    });

    describe("uploads at once", () => {
      const slowly = async (as: As, count: number) => {
        const all = Array.from({ length: count }, () => endless(300_000));
        const answers = all.map(({ body }) => upload(body, as));
        await until(() => all.every(({ seen }) => seen.sent === 300_000));
        return answers;
      };
      const whole = (of: Person) => call(of.session, "POST", "/items", { meta: { collectionId: of.personal, kind: "skill" }, archive: skill() });
      const busy = (answer: Answer) => expect([answer.status, answer.error, answer.headers.get("retry-after")]).toEqual([429, "rate_limited", "5"]);
      const ended = async (answers: Promise<Response>[]) => {
        vi.advanceTimersByTime(120_000);
        for (const answer of await Promise.all(answers)) expect(answer.status).toBe(422);
      };

      it("are two for an account, whatever its credentials, and others go on", async () => {
        const answers = [...(await slowly(who.session, 1)), ...(await slowly(await token(rt, who.id, "write"), 1))];
        busy(await whole(who));
        expect((await call(who.session, "GET", "/me")).status).toBe(200);
        expect((await whole(await person(rt))).status).toBe(201);
        await ended(answers);
        expect((await whole(who)).status).toBe(201);
      });

      it.each(["read", "read_link"] as const)("leave one to the owner of a %s credential", async (role) => {
        const [one, two] = [await token(rt, who.id, role, role === "read_link" ? who.personal : undefined), await token(rt, who.id, role, role === "read_link" ? who.personal : undefined)];
        const answers = await slowly(one, 1);
        for (const as of [one, two]) busy(await call(as, "POST", "/items", { meta: { collectionId: who.personal, kind: "skill" }, archive: skill() }));
        expect((await whole(who)).status).toBe(201);
        await ended(answers);
      });

      it("are ten for all accounts together", async () => {
        const five = await Promise.all(Array.from({ length: LIMITS.uploadsAtOnce / LIMITS.uploadsAtOncePerUser }, () => person(rt)));
        const answers = (await Promise.all(five.map((p) => slowly(p.session, LIMITS.uploadsAtOncePerUser)))).flat();
        busy(await whole(who));
        await ended(answers);
        expect((await whole(who)).status).toBe(201);
      });
    });
  });

  it("names every problem of a query, or of a body, at once", async () => {
    const fields = async (method: string, path: string, ask: object) => fieldsOf(await call(who.session, method, path, ask)).map((f) => `${f.field} ${f.reason}`).sort();
    expect(await fields("POST", "/collections", { json: { other: 1, description: 5 } })).toEqual(["description type", "name missing", "other unknown"]);
    expect(await fields("POST", "/tokens", { json: { name: "", role: "read_link", scope: "all", collectionId: "a", more: 1 } })).toEqual(["collectionId value", "more unknown", "name value", "scope value"]);
    const same = { itemId: "a", baseVersion: 1, baseCollectionId: "b" };
    expect(await fields("POST", "/items/move", { json: { items: [same, null, same], toCollectionId: 5 } })).toEqual(["items.1 type", "items.2.itemId value", "toCollectionId type"]);
    // The archive belongs to the same body as `meta`
    expect(await fields("POST", "/items", { meta: { kind: "skill", repositoryPath: "a", more: 1 } })).toEqual(["archive missing", "meta.collectionId missing", "meta.more unknown", "meta.repositoryPath value"]);
    expect(await fields("POST", "/items/x/versions", { meta: { baseVersion: "1" } })).toEqual(["archive missing", "meta.baseCollectionId missing", "meta.baseVersion type"]);
    expect(await fields("POST", "/items/x/versions", { meta: { baseVersion: "1", deleted: ["a"] } })).toEqual(["meta.baseCollectionId missing", "meta.baseVersion type"]);
    const cookie = `next-auth.session-token=${who.session.cookie}`;
    const twice = await checked("GET", "/items", await handle(new Request(`${ORIGIN}/api/v2/items?kind=skill&kind=agent&limit=x&more=1`, { headers: { cookie } })));
    expect(fieldsOf(twice).map((f) => `${f.field} ${f.reason}`).sort()).toEqual(["kind value", "limit type", "more unknown"]);
  });

  it("takes a time only as it gave it", async () => {
    const { id, updatedAt } = await item(who.session, who.personal);
    const change = (baseUpdatedAt: string) => call(who.session, "PATCH", `/items/${id}`, { json: { baseUpdatedAt, name: "New" } });
    for (const other of [updatedAt.replace("Z", "999Z"), updatedAt.replace(/\.\d+Z/, "Z"), updatedAt.replace("Z", "+00:00"), "2026-02-31T10:00:00.000Z"]) {
      expect(fieldsOf(await change(other)), other).toEqual([{ field: "baseUpdatedAt", reason: "value" }]);
    }
    expect((await change(updatedAt)).status).toBe(200);
  });

  it.each(named.filter(([, op]) => !op.requestBody && op.method !== "GET"))("%s refuses a body, and runs with an empty one", async (id, op) => {
    const send = async (body: BodyInit) => {
      const { url, headers } = request(who.session, op.method, pathOf(op), { query: goodQuery(op) });
      return checked(op.method, pathOf(op), await handle(new Request(url, { method: op.method, headers, body, duplex: "half" } as RequestInit)));
    };
    const stream = (...chunks: string[]) => new ReadableStream({ start(c) { for (const chunk of chunks) c.enqueue(Buffer.from(chunk)); c.close(); } });
    for (const body of ['{"extra":true}', "x".repeat(700_000), stream("", "x")]) {
      forgetRates();
      expect(fieldsOf(await send(body))).toEqual([{ field: "body", reason: "unknown" }]);
    }
    if (!ends.includes(id)) expect((await send(stream(""))).error).not.toBe("invalid_request");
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
        const all = { ...asPage(who.session), origin: ORIGIN, "content-type": "application/json", ...headers };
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
      const max = LIMITS.jsonRequestBytes;
      const over = max + 1;
      const details = { limit: "jsonRequestBytes" satisfies Limit, max };
      for (const headers of [{ "content-length": `${over}` }, { "transfer-encoding": "chunked" }] as Record<string, string>[]) {
        const answer = await send(headers, over);
        expect(answer).toMatchObject({ status: 413, body: { error: "request_too_large", details } });
      }
      // Exactly the limit is read whole: spaces are no JSON
      expect(await send({ "transfer-encoding": "chunked" }, max)).toMatchObject({ status: 422, body: { error: "invalid_request" } });
      expect(bytesRead).toBeGreaterThan(max);
    });
  });

  it("does not wait for the rest of a body that is announced as far too large", async () => {
    const body = new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(10)) });
    const headers = { ...asPage(who.session), origin: ORIGIN, "content-type": "application/json", "content-length": "900000000" } as HeadersInit;
    const start = Date.now();
    const answer = await handle(new Request("http://localhost/api/v2/me", { method: "PATCH", headers, body, duplex: "half" } as RequestInit));
    expect([answer.status, answer.headers.get("connection"), Date.now() - start < 2_000]).toEqual([413, "close", true]);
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
      // Guessing a credential counts too. A browser forgets its dead cookie also then
      const dead = await handle(request({ cookie: "gone" }, "GET", "/me"));
      expect([dead.status, dead.headers.get("set-cookie")]).toEqual([429, expect.stringMatching(/^next-auth\.session-token=; .*Max-Age=0/)]);
      expect((await handle(request({ cookie: "gone", bearer: "lp_no" }, "GET", "/me"))).headers.has("set-cookie")).toBe(false);
      expect(await tries(1, { bearer: "lp_no" }, "GET", "/me")).toEqual([429]);
      const start = { json: { codeChallenge: "a".repeat(43), machine: "m", role: "read", scope: "all" }, headers: { "x-forwarded-for": "192.0.2.3" } };
      expect(await tries(LIMITS.cliLoginsPerMinute + 1, {}, "POST", "/cli/logins", start)).toEqual([...Array(LIMITS.cliLoginsPerMinute).fill(201), 429]);
    } finally {
      forgetRates();
    }
  }, 60_000);

  it.each(["read_link", "write"] as const)("a %s that uses up its requests leaves the browser of its owner free to revoke it", async (role) => {
    const as = await token(rt, who.id, role, await collection(rt, who.id));
    const other = await token(rt, who.id, "read_link", await collection(rt, who.id));
    forgetRates();
    await times(LIMITS.requestsPerMinute, () => handle(request(as, "GET", "/me")));
    expect((await handle(request(as, "GET", "/me"))).status).toBe(429);
    expect((await handle(request(other, "GET", "/me"))).status).toBe(200);
    expect((await handle(request(who.session, "DELETE", `/tokens/${as.id}`))).status).toBe(204);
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

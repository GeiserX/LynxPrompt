import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import errors from "../../spec/errors.json";
import { writeZip, type FileContent } from "../../packages/core/src";
import type { ApiToken, Collection } from "@/generated/prisma/client";
import { sha256 } from "@/server/access";
import { handle } from "@/server/api/handler";
import { newId } from "@/server/change";
import { connect } from "@/server/import/source";
import { freshStart } from "@/server/instance";
import { migrate } from "@/server/migrate";
import { forgetRates } from "@/server/rate";
import { makeRuntime, useRuntime, type Runtime } from "@/server/runtime";
import { readKeys } from "@/server/sealing";
import { insertToken } from "@/server/tokens";
import { migrated, serverOf } from "./databases";

// Accounts, requests and answers for the tests of the API. Every answer is
// compared with spec/openapi.yaml.

export const ORIGIN = "http://localhost:3000";
export const api = YAML.parse(readFileSync(resolve(process.cwd(), "spec/openapi.yaml"), "utf8"));
export const operations = Object.entries(api.paths as Record<string, any>).flatMap(([path, methods]) =>
  Object.entries(methods as Record<string, any>).map(([method, op]) => ({ path, method: method.toUpperCase(), ...op }))
) as ({ path: string; method: string; operationId: string } & Record<string, any>)[];

const $defs = JSON.parse(JSON.stringify(api.components.schemas).replaceAll("#/components/schemas/", "#/$defs/"));
const checks = new Map<string, z.ZodType>();
/** Refuses an answer that the contract does not describe. */
function check(schema: object, value: unknown, where: string): void {
  const text = JSON.stringify(schema).replaceAll("#/components/schemas/", "#/$defs/");
  if (!checks.has(text)) checks.set(text, z.fromJSONSchema({ ...JSON.parse(text), $defs }) as z.ZodType);
  const result = checks.get(text)!.safeParse(value);
  if (!result.success) throw new Error(`${where} is not what openapi.yaml says: ${JSON.stringify(result.error.issues).slice(0, 2000)}`);
}
export const checkSchema = (name: string, value: unknown) => check({ $ref: `#/$defs/${name}` }, value, name);

export const env = (url: string, more: Record<string, string> = {}): Record<string, string> => ({
  DATABASE_URL: url, NEXTAUTH_URL: ORIGIN, NEXTAUTH_SECRET: "a-secret-of-the-tests", DATA_ENCRYPTION_KEY: randomBytes(32).toString("hex"), ...more,
});

/** A server on its own new database, with the login that `migrate` gives it. */
export async function world(label: string, more: Record<string, string> = {}, schema?: string): Promise<Runtime> {
  process.env.NEXTAUTH_URL = ORIGIN;
  process.env.TRUSTED_PROXY = "1";
  const owner = await migrated(label, undefined, schema);
  const { login, url } = serverOf(owner);
  const settings = env(url, more);
  const db = await connect(owner);
  try {
    await migrate(db, schema ?? "public", login);
    await freshStart(db, readKeys(settings), true);
  } finally {
    await db.end();
  }
  const rt = await makeRuntime(settings);
  useRuntime(rt);
  return rt;
}
export async function endWorld(rt: Runtime | undefined): Promise<void> {
  useRuntime(undefined);
  await rt?.db.$disconnect();
  await rt?.pool.end();
}

const realTimeout = setTimeout;
/** Waits in real time, also when a test holds the clock. `vi.waitFor` would move that one. */
export async function until(done: () => boolean): Promise<void> {
  for (const from = performance.now(); !done(); ) {
    if (performance.now() - from > 5000) throw new Error(`never came true: ${done}`);
    await new Promise((next) => realTimeout(next, 5));
  }
}

// ---- who asks

export type As = { cookie?: string; bearer?: string };
export type Person = { id: string; email: string; personal: string; session: As };

/** The account of each cookie. Requests name it, like the pages do. */
const accounts = new Map<string, string>();
export const belongs = (as: As, userId: string): void => void accounts.set(as.cookie!, userId);
/** What a page sends with a session. */
export const asPage = ({ cookie = "" }: As): Record<string, string> => ({ cookie: `next-auth.session-token=${cookie}`, ...(accounts.has(cookie) ? { "x-for-account": accounts.get(cookie)! } : {}) });
export async function signIn(rt: Runtime, userId: string): Promise<As> {
  const cookie = randomBytes(32).toString("hex");
  belongs({ cookie }, userId);
  const now = new Date();
  await rt.db.session.create({ data: { id: newId(), userId, tokenHash: sha256(cookie), createdAt: now, expires: new Date(now.getTime() + 3_600_000) } });
  return { cookie };
}

export async function person(rt: Runtime, more: { role?: "user" | "admin"; canPublish?: boolean; name?: string } = {}): Promise<Person> {
  const id = newId();
  const email = `${id}@example.com`;
  const now = new Date();
  const personal = newId();
  await rt.db.user.create({
    data: {
      id, email, emailVerified: now, createdAt: now, updatedAt: now, name: "Someone", ...more,
      collections: { create: { id: personal, name: "Personal", isPersonal: true, createdAt: now, updatedAt: now } },
    },
  });
  return { id, email, personal, session: await signIn(rt, id) };
}

export async function collection(rt: Runtime, userId: string, more: Partial<Pick<Collection, "name" | "visibility" | "description">> = {}): Promise<string> {
  const id = newId();
  const now = new Date();
  await rt.db.collection.create({ data: { id, userId, name: "Things", createdAt: now, updatedAt: now, ...more } });
  return id;
}

export async function token(rt: Runtime, userId: string, role: ApiToken["role"], collectionId?: string): Promise<As & { id: string }> {
  const made = await insertToken(rt.db, userId, { name: "t", role, scope: collectionId ? "collection" : "all", collectionId, expiresInDays: 1 });
  return { bearer: made.secret, id: made.token.id };
}

// ---- files

export const file = (path: string, text: string | Uint8Array, executable = false): FileContent => ({ path, data: Buffer.from(text as string), executable });
export const skill = (name = "tidy-notes", ...more: FileContent[]) => writeZip([file("SKILL.md", `---\nname: ${name}\ndescription: Tidies notes.\n---\nText\n`), ...more]);

/** A private skill of the owner, version 1. */
export async function item(owner: As, collectionId: string, archive: Uint8Array = skill(), kind = "skill"): Promise<{ id: string; updatedAt: string; version: number }> {
  const answer = await call(owner, "POST", "/items", { meta: { collectionId, kind }, archive });
  if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
  return answer.body;
}
export const publicNow = (rt: Runtime, id: string, visibility: "public" | "private" = "public") => rt.db.collection.update({ where: { id }, data: { visibility } });

// ---- requests

export type Ask = { query?: Record<string, string>; json?: unknown; meta?: unknown; archive?: Uint8Array; headers?: Record<string, string | null> };
export type Answer = { status: number; body: any; headers: Headers; bytes: Buffer; error?: string };

export function request(as: As, method: string, path: string, { query, json, meta, archive, headers = {} }: Ask = {}): Request {
  const url = new URL(`${ORIGIN}/api/v2${path}`);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
  const all = new Headers({ "x-forwarded-for": "192.0.2.1" });
  if (as.bearer) all.set("authorization", `Bearer ${as.bearer}`);
  if (as.cookie) for (const [key, value] of Object.entries(asPage(as))) all.set(key, value);
  if (as.cookie && method !== "GET") all.set("origin", ORIGIN);
  let body: BodyInit | undefined;
  if (json !== undefined) {
    all.set("content-type", "application/json");
    body = JSON.stringify(json);
  }
  if (meta !== undefined || archive) {
    const form = new FormData();
    if (meta !== undefined) form.set("meta", JSON.stringify(meta));
    if (archive) form.set("archive", new Blob([new Uint8Array(archive)]), "a.zip");
    body = form;
  }
  for (const [key, value] of Object.entries(headers)) if (value === null) all.delete(key); else all.set(key, value);
  return new Request(url, { method, headers: all, body });
}

const operationOf = (method: string, path: string) => {
  const fits = operations.filter((op) => op.method === method && new RegExp(`^${op.path.replace(/\{\w+\}/g, "[^/]+")}$`).test(path));
  return fits.find((op) => !op.path.includes("{")) ?? fits[0];
};

/** Asks, and holds the answer against openapi.yaml and errors.json. */
export async function call(as: As, method: string, path: string, ask: Ask = {}): Promise<Answer> {
  forgetRates();
  const response = await handle(request(as, method, path, ask));
  return checked(method, path, response);
}

export async function checked(method: string, path: string, response: Response): Promise<Answer> {
  const where = `${method} ${path} ${response.status}`;
  const { headers, status } = response;
  for (const [name, value] of [["cache-control", "no-store"], ["x-content-type-options", "nosniff"], ["referrer-policy", "no-referrer"], ["etag", null]] as const) {
    if (headers.get(name) !== value) throw new Error(`${where}: ${name} is ${headers.get(name)}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const type = headers.get("content-type");
  const body = type?.startsWith("application/json") ? JSON.parse(bytes.toString("utf8")) : undefined;
  // A query in the path fits no operation, so the answer would go through unchecked
  if (path.includes("?")) throw new Error(`${where}: give the query apart from the path`);
  const op = operationOf(method, path);
  if (!op) return { status, body, headers, bytes, error: body?.error };
  if (status >= 400) {
    const known = (errors.errors as Record<string, { status: number; details?: string[] }>)[body.error];
    if (![...op["x-errors"], ...errors.onEveryOperation].includes(body.error)) throw new Error(`${where}: ${body.error} is not an error of this operation`);
    if (known.status !== status) throw new Error(`${where}: ${body.error} has another status`);
    for (const key of known.details ?? []) if (!(key in body.details)) throw new Error(`${where}: ${body.error} has no ${key}`);
    checkSchema("Error", body);
    const own = op["x-errors"].includes(body.error) && op.responses[status].content["application/json"].schema;
    if (own) check(own, body, where);
    return { status, body, headers, bytes, error: body.error };
  }
  const shape = op.responses[status];
  if (!shape) throw new Error(`${where} is not an answer of this operation`);
  const schema = shape.content?.["application/json"]?.schema;
  if (schema) check(schema, body, where);
  else if (shape.content?.["application/zip"]) {
    for (const name of Object.keys(shape.headers)) if (!headers.has(name)) throw new Error(`${where}: no ${name}`);
  } else if (bytes.length) throw new Error(`${where} has a body`);
  return { status, body, headers, bytes };
}

/** Many requests, a few at a time, so that a test that uses up a limit ends in time on a busy machine too. */
export async function times<T>(count: number, ask: () => Promise<T>): Promise<T[]> {
  const got: T[] = [];
  while (got.length < count) got.push(...(await Promise.all(Array.from({ length: Math.min(20, count - got.length) }, ask))));
  return got;
}

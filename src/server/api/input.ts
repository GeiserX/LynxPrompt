import { z } from "zod";
import { isJunk, LIMITS, pathRule, type Limit } from "../../../packages/core/src";
import { ApiError, invalid, type Field } from "./errors";
import { partsOf } from "./multipart";

// The shapes of requests. Every problem becomes one entry of `fields` in
// `invalid_request`, as spec/errors.json says.

const characters = (text: string) => [...text].length;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const atMost = (limit: Limit, size: (value: string) => number = characters) =>
  [(value: string) => size(value) <= LIMITS[limit], { params: { limit } }] as const;

/** Text that the database keeps as it was sent. */
const text = z.string().refine((v) => v.isWellFormed() && !v.includes("\0"));
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const name = text
  .transform((v) => v.trim())
  .pipe(z.string().refine((v) => v !== "" && !/\p{Cc}/u.test(v)).refine(...atMost("nameCharacters")));
export const description = text.refine(...atMost("descriptionCharacters")).nullable();
export const note = text.refine(...atMost("noteCharacters"));
export const search = text.refine(...atMost("searchCharacters"));
export const repositoryRoot = text.refine(...atMost("pathBytes", bytes)).nullable();
export const kind = z.enum(["skill", "instructions", "agent", "mcp"]);
/** As the server writes it: UTC with milliseconds. Another form could name a moment that is not the one of the row. */
export const time = z.iso.datetime({ precision: 3 }).transform((v) => new Date(v));
export const version = z.int().min(1);
export const days = z.int().min(1).refine((v) => v <= LIMITS.tokenDaysMax, { params: { limit: "tokenDaysMax" } });

/** The folder of a file in its repository. A broken path rule has its own error, a system or git folder has not. */
export const repositoryPath = z.string().refine((v) => v === "" || pathRule(v) !== null || !isJunk(v)).nullable();
export function checkRepositoryPath(path: string | null | undefined): void {
  const rule = path ? pathRule(path) : null;
  if (rule) throw new ApiError("path_refused", { paths: [{ path, rule }] });
}

/** Numbers and switches in a query arrive as text. */
export const fromText = {
  number: (then: z.ZodType<number, number>) =>
    z.string().refine((v) => /^-?\d{1,15}$/.test(v), { params: { reason: "type" }, abort: true }).transform(Number).pipe(then),
  boolean: z.string().refine((v) => v === "true" || v === "false", { params: { reason: "type" } }).transform((v) => v === "true"),
};
export const paging = {
  limit: fromText
    .number(z.int().min(1).refine((v) => v <= LIMITS.pageSizeMax, { params: { limit: "pageSizeMax" } }))
    .default(LIMITS.pageSizeDefault),
  cursor: z.string().optional(),
};
/** A number in an address. No version has one above what the column holds, so such an address finds nothing. */
export const versionInPath = fromText.number(z.int().min(1).transform((v) => Math.min(v, 2_147_483_647)));

function problems(issue: z.core.$ZodIssue, source: unknown, prefix: string[]): Field[] {
  const path = issue.path.map(String);
  const field = [...prefix, ...path].join(".");
  if (issue.code === "unrecognized_keys") return issue.keys.map((key) => ({ field: [...prefix, ...path, key].join("."), reason: "unknown" as const }));
  const value = path.reduce((at: any, key) => (at === null || at === undefined ? undefined : at[key]), source);
  if (value === undefined) return [{ field, reason: "missing" }];
  const params = issue.code === "custom" ? (issue.params as { limit?: Limit; reason?: "type" } | undefined) : undefined;
  if (params?.limit) return [{ field, reason: "limit", limit: params.limit }];
  if (params?.reason) return [{ field, reason: params.reason }];
  const wrongType = issue.code === "invalid_type" || (issue.code === "invalid_value" && typeof value !== "string");
  return [{ field, reason: wrongType ? "type" : "value" }];
}

/** For a rule between fields: it runs also when a field alone is wrong, so one answer names every problem. */
export const always = { when: ({ value }: { value: unknown }) => typeof value === "object" && value !== null && !Array.isArray(value) };

/** What a schema makes of a value, or every problem. `prefix` stands in front of each field, like `meta` for the JSON part of an upload. */
function judge<T extends z.ZodType>(schema: T, source: unknown, prefix: string[] = []): { data: z.output<T>; fields: null } | { data?: undefined; fields: Field[] } {
  const result = schema.safeParse(source);
  if (result.success) return { data: result.data, fields: null };
  return { fields: result.error.issues.flatMap((issue) => problems(issue, source, prefix)).map((f) => ({ ...f, field: f.field || "body" })) };
}

export function read<T extends z.ZodType>(schema: T, source: unknown): z.output<T> {
  const { data, fields } = judge(schema, source);
  if (fields) throw invalid(...fields);
  return data;
}

export function readQuery<T extends z.ZodType>(schema: T, query: URLSearchParams): z.output<T> {
  const [seen, twice] = [new Set<string>(), new Set<string>()];
  for (const key of query.keys()) (seen.has(key) ? twice : seen).add(key);
  const { data, fields } = judge(schema, Object.fromEntries(query));
  const wrong = [...[...twice].map((field) => ({ field, reason: "value" as const })), ...(fields ?? []).filter((f) => !twice.has(f.field))];
  if (wrong.length) throw invalid(...wrong);
  return data!;
}

// ---- bodies

/** How long a body may take to arrive. */
const LONGEST = { jsonRequestBytes: LIMITS.jsonRequestSeconds, requestBytes: LIMITS.uploadSeconds };
/** What is read and dropped of a body that nobody uses, before the connection closes. */
const REST = { bytes: 10_000_000, seconds: 5 };
const unreadable = () => invalid({ field: "body", reason: "value" });

/** The whole body, or `request_too_large` as soon as one byte is too many. Nothing more is kept in memory then. */
export async function readBody(request: Request, limit: "jsonRequestBytes" | "requestBytes" = "jsonRequestBytes"): Promise<Buffer> {
  const max = LIMITS[limit];
  const tooLarge = new ApiError("request_too_large", { limit, max });
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  let isLate = false;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => { isLate = true; fail(unreadable()); }, LONGEST[limit] * 1000)));
  try {
    if (Number(request.headers.get("content-length")) > max) throw tooLarge;
    const chunks: Uint8Array[] = [];
    for (let size = 0; ; ) {
      const { done, value } = await Promise.race([reader.read().catch(() => Promise.reject(unreadable())), late]);
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > max) throw tooLarge;
      chunks.push(value);
    }
  } finally {
    clearTimeout(timer);
    // A body that is late stays locked, and `readRest` waits for no more of it
    if (!isLate) reader.releaseLock();
  }
}

/**
 * Whether the body has arrived to its end. What is left of it is read and dropped, if that is little and comes
 * soon. The next request on the connection stands behind it, so without the end the connection has to close.
 */
export async function readRest(request: Request): Promise<boolean> {
  if (!request.body) return true;
  if (request.body.locked) return false;
  // It would never come to its end below
  if (Number(request.headers.get("content-length")) > LIMITS.requestBytes + REST.bytes) return false;
  const reader = request.body.getReader();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), REST.seconds * 1000)));
  try {
    for (let left = REST.bytes; left > 0; ) {
      const next = await Promise.race([reader.read(), late]);
      if (!next) return false;
      if (next.done) return true;
      left -= next.value.length;
    }
    return false;
  } catch {
    // The connection is gone
    return false;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

/** For an operation that has no body: whatever one says, it would be ignored. */
export async function readNoBody(request: Request): Promise<void> {
  const announced = Number(request.headers.get("content-length")) > 0;
  if (announced || (await readBody(request).then((body) => body.length > 0, () => true))) throw invalid({ field: "body", reason: "unknown" });
}

const mediaType = (request: Request) => (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();

/** The value, or undefined when this is no JSON in UTF-8. JSON itself has no undefined. */
function fromJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

export async function readJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
  if (mediaType(request) !== "application/json") throw new ApiError("unsupported_media_type");
  const source = fromJson(await readBody(request));
  if (source === undefined) throw unreadable();
  return read(schema, source);
}

/**
 * `multipart/form-data` with `meta` (JSON) and `archive` (zip). Both may be sent
 * with or without a file name. `needsArchive` gets `meta` as it was sent.
 */
export async function readUpload<T extends z.ZodType>(request: Request, schema: T, needsArchive: (meta: any) => boolean): Promise<{ meta: z.output<T>; archive?: Uint8Array }> {
  if (mediaType(request) !== "multipart/form-data") throw new ApiError("unsupported_media_type");
  const parts = partsOf(await readBody(request, "requestBytes"), request.headers.get("content-type")!);
  if (!parts) throw unreadable();
  const wrong = new Map<string, Field>();
  const sent = new Map<string, Buffer>();
  for (const [name, data] of parts) {
    if (name !== "meta" && name !== "archive") wrong.set(name, { field: name, reason: "unknown" });
    else if (sent.has(name)) wrong.set(name, { field: name, reason: "value" });
    sent.set(name, data);
  }
  const source = sent.has("meta") ? fromJson(sent.get("meta")!) : undefined;
  if (!wrong.has("meta") && source === undefined) wrong.set("meta", { field: "meta", reason: sent.has("meta") ? "value" : "missing" });
  if (!sent.has("archive") && needsArchive(source)) wrong.set("archive", { field: "archive", reason: "missing" });
  const { data, fields } = wrong.has("meta") ? { fields: null } : judge(schema, source, ["meta"]);
  if (wrong.size || fields) throw invalid(...wrong.values(), ...(fields ?? []));
  return { meta: data!, archive: sent.get("archive") };
}

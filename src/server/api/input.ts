import { z } from "zod";
import { isJunk, LIMITS, pathRule, type Limit } from "../../../packages/core/src";
import { ApiError, invalid, type Field } from "./errors";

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
export const time = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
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

/** `prefix` stands in front of every field, like `meta` for the JSON part of an upload. */
export function read<T extends z.ZodType>(schema: T, source: unknown, prefix: string[] = []): z.output<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const fields = result.error.issues.flatMap((issue) => problems(issue, source, prefix));
  throw invalid(...fields.map((f) => ({ ...f, field: f.field || "body" })));
}

export function readQuery<T extends z.ZodType>(schema: T, query: URLSearchParams): z.output<T> {
  const twice = [...new Set([...query.keys()].filter((key) => query.getAll(key).length > 1))];
  if (twice.length) throw invalid(...twice.map((field) => ({ field, reason: "value" as const })));
  return read(schema, Object.fromEntries(query));
}

const mediaType = (request: Request) => (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();

/** The whole body, or `request_too_large` as soon as one byte is too many. Nothing more is kept in memory then. */
export async function readBody(request: Request): Promise<Buffer> {
  const max = LIMITS.requestBytes;
  const tooLarge = new ApiError("request_too_large", { limit: "requestBytes", max });
  if (Number(request.headers.get("content-length")) > max) throw tooLarge;
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(() => {
      throw invalid({ field: "body", reason: "value" });
    });
    if (done) return Buffer.concat(chunks, size);
    size += value.length;
    if (size > max) {
      // A client that still sends would miss the answer if the connection closed. So the rest is read and dropped.
      void (async () => { while (!(await reader.read()).done); })().catch(() => {});
      throw tooLarge;
    }
    chunks.push(value);
  }
}

function parseJson(bytes: Uint8Array, field: string): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalid({ field, reason: "value" });
  }
}

export async function readJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
  if (mediaType(request) !== "application/json") throw new ApiError("unsupported_media_type");
  return read(schema, parseJson(await readBody(request), "body"));
}

/** `multipart/form-data` with `meta` (JSON) and `archive` (zip). Both may be sent as text or as a file. */
export async function readUpload<T extends z.ZodType>(request: Request, schema: T): Promise<{ meta: z.output<T>; archive?: Uint8Array }> {
  if (mediaType(request) !== "multipart/form-data") throw new ApiError("unsupported_media_type");
  const body = await readBody(request);
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(body), { headers: { "Content-Type": request.headers.get("content-type")! } }).formData();
  } catch {
    throw invalid({ field: "body", reason: "value" });
  }
  const keys = [...form.keys()];
  const wrong = [...new Set(keys)].flatMap((field): Field[] => {
    if (field !== "meta" && field !== "archive") return [{ field, reason: "unknown" }];
    return keys.filter((k) => k === field).length > 1 ? [{ field, reason: "value" }] : [];
  });
  if (!form.has("meta")) wrong.push({ field: "meta", reason: "missing" });
  if (wrong.length) throw invalid(...wrong);
  const part = async (key: string) => new Uint8Array(await new Response(form.get(key)!).arrayBuffer());
  const meta = read(schema, parseJson(await part("meta"), "meta"), ["meta"]);
  return { meta, archive: form.has("archive") ? await part("archive") : undefined };
}

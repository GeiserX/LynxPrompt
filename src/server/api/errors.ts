import spec from "../../../spec/errors.json";
import { LIMITS, type Limit, type Refused } from "../../../packages/core/src";

export type ErrorCode = keyof typeof spec.errors;
export type Field = { field: string; reason: "missing" | "unknown" | "type" | "value" | "limit"; limit?: Limit };

const number = (value: unknown) => Number(value).toLocaleString("en-US");

// One plain sentence per code. Clients branch on the code, never on this text.
const MESSAGES: Record<ErrorCode, string | ((details: Record<string, any>) => string)> = {
  sign_in_required: "Sign in first.",
  invalid_credential: "This sign-in or token is not valid any more. Sign in again.",
  other_account: "This request is meant for another account than the one that is signed in.",
  origin_refused: "This request does not come from the pages of this server.",
  publishing_off: "This account may not publish. An admin of this server can allow it.",
  not_found: spec.errors.not_found.body.message,
  method_not_allowed: "This address does not take this method.",
  version_conflict: "This item has a newer version.",
  changed_since_read: "This was changed after you read it.",
  review_required: "Everyone will see these files. Look at them first.",
  review_outdated: "The collection changed after you looked at it.",
  collection_not_empty: (d) => `This collection still holds ${number(d.itemCount)} items. Move or delete them first.`,
  current_version: "The current version cannot be deleted. Save a new one first.",
  login_closed: "This login is closed. Start a new one in the terminal.",
  request_too_large: (d) => `The request is larger than ${number(d.max)} bytes.`,
  unsupported_media_type: "The body has the wrong content type.",
  invalid_request: (d) => `Something in the request is wrong: ${d.fields.map((f: Field) => f.field).join(", ")}.`,
  limit_exceeded: (d) => `${d.path === undefined ? "This" : `The file ${d.path}`} goes over the limit ${d.limit}: ${number(d.actual)} of ${number(d.max)}.`,
  path_refused: "Some file paths are not allowed.",
  archive_refused: "The zip cannot be used.",
  junk_files: "The zip holds files of the operating system or of git.",
  kind_refused: "The files do not fit this kind.",
  edit_refused: "The list of deleted files does not fit.",
  personal_collection: "The personal collection cannot do this.",
  scope_widened: "This gives more access than the terminal asked for.",
  wrong_code: "The code is wrong.",
  rate_limited: (d) => `Too many requests. Wait ${number(d.retryAfterSeconds)} seconds.`,
  internal: "The server failed. Nothing was saved.",
  unavailable: "The server is not ready.",
  instance_full: "This server has no room left.",
};

/** An answer that is not a success. Its own message has no detail in it, because messages reach logs. */
export class ApiError extends Error {
  constructor(readonly code: ErrorCode, readonly details?: Record<string, unknown>) {
    super(code);
    this.name = "ApiError";
  }
}

export const invalid = (...fields: Field[]) => new ApiError("invalid_request", { fields });
export const overLimit = (limit: Limit, actual: number) => new ApiError("limit_exceeded", { limit, max: LIMITS[limit], actual });
export const fromRefused = ({ code, details }: Refused) => new ApiError(code, details);

export function errorResponse({ code, details }: ApiError): Response {
  const message = MESSAGES[code];
  const headers: Record<string, string> = code === "rate_limited" ? { "Retry-After": String(details!.retryAfterSeconds) } : {};
  const body = { error: code, message: typeof message === "string" ? message : message(details!), ...(details ? { details } : {}) };
  return Response.json(body, { status: spec.errors[code].status, headers });
}

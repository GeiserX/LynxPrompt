import spec from "../../../spec/errors.json";
import limits from "../../../spec/limits.json";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { explain, pathText, ruleText } from "@/lib/problems";
import { LIMITS, type Limit, type Refused } from "../../../packages/core/src";

export type ErrorCode = keyof typeof spec.errors;
export type Field = { field: string; reason: "missing" | "unknown" | "type" | "value" | "limit"; limit?: Limit };

const number = (value: unknown) => Number(value).toLocaleString("en-US");

/** The first few of a list in words. All of them are in `details`. */
function some<T>(list: T[], words: (one: T) => string, between: string): string {
  const more = list.length - 5;
  return [...list.slice(0, 5).map(words), ...(more > 0 ? [between === " " ? `And ${number(more)} more.` : `and ${number(more)} more`] : [])].join(between);
}

const REASONS: Record<Field["reason"], string> = {
  missing: "is missing", unknown: "is not a field of this request", type: "has the wrong type", value: "has a value that is not valid", limit: "is over its limit",
};
function fieldText({ field, reason, limit }: Field): string {
  if (field === "body" && reason === "value") return "The body is not in the right form, or it did not arrive whole and in time.";
  if (field === "body" && reason === "unknown") return "This request takes no body.";
  return `${visible(field)} ${limit ? `is over the limit of ${number(LIMITS[limit])} ${limits.limits[limit].unit}` : REASONS[reason]}.`;
}

// One plain text per code, with the words of the website for the rules. It says what is wrong and names the
// limit, for a person who reads the answer. Clients branch on the code and `details`, never on this text.
const MESSAGES: Record<ErrorCode, string | ((details: Record<string, any>) => string)> = {
  sign_in_required: "Sign in first.",
  invalid_credential: "This sign-in or token is not valid. It is mistyped or cut off, has expired, or was revoked. Check the token, or sign in again.",
  other_account: "This request is meant for another account than the one that is signed in.",
  origin_refused: "This request does not come from the pages of this server.",
  publishing_off: "This account cannot publish. An admin of this server can allow it.",
  not_found: spec.errors.not_found.body.message,
  method_not_allowed: "This address does not take this method.",
  version_conflict: "This item has a newer version.",
  changed_since_read: "This was changed after you read it.",
  review_required: "Everyone will see these files. Look at them first.",
  review_outdated: "The collection changed after you looked at it.",
  collection_not_empty: (d) => `This collection still holds ${count(d.itemCount, "item")}. Move or delete ${d.itemCount === 1 ? "it" : "them"} first.`,
  current_version: "The current version cannot be deleted. Save a new one first.",
  login_closed: "This login is closed. Start a new one in the terminal.",
  request_too_large: (d) => `The request is larger than ${number(d.max)} bytes.`,
  unsupported_media_type: "The body has the wrong content type.",
  invalid_request: (d) => some(d.fields as Field[], fieldText, " "),
  limit_exceeded: (d) => `${d.path === undefined ? "" : `${visible(d.path)}: `}${explain("limit_exceeded", d)}`,
  path_refused: (d) => some(d.paths as { path: string; rule: string }[], (p) => `${visible(p.path)}: ${pathText(p.rule)}`, " "),
  archive_refused: (d) => explain("archive_refused", d),
  junk_files: (d) => `The zip holds files of the operating system or of git: ${some(d.paths as string[], visible, ", ")}. Leave them out.`,
  // Most often it is a colon and a space in a description without quotes, which nobody sees in the file
  kind_refused: (d) => `${ruleText(d.rule)}${d.rule === "skill_frontmatter_invalid" ? " The block is YAML, so a text with a colon and a space in it needs quotes." : ""}`,
  edit_refused: (d) => `${d.rule === "delete_unknown" ? "`deleted` names files that this version does not have" : "These files are in `deleted` and in the zip"}: ${some(d.paths as string[], visible, ", ")}.`,
  personal_collection: "The personal collection cannot do this.",
  scope_widened: "This gives more access than the terminal asked for.",
  wrong_code: "The code is wrong.",
  rate_limited: (d) => `Too many requests. Wait ${count(d.retryAfterSeconds, "second")}.`,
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

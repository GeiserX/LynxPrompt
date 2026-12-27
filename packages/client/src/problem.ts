import { asText, checkKind, editFiles, Refused, type FileContent, type Kind } from "../../core/src";
import { formOf, readFrontmatter } from "../../core/src/kinds";
import { count, line, listed, visible, type Line } from "./text";

/**
 * Why a command stopped. `code` is for scripts, the message says what happened
 * and what to do next. Codes of the server keep their name.
 */
export class Problem extends Error {
  constructor(readonly code: string, readonly line: Line, readonly details: Record<string, unknown> = {}) {
    super(line);
    this.name = "Problem";
  }
}

export const isProblem = (error: unknown, ...codes: string[]): error is Problem => error instanceof Problem && codes.includes(error.code);

/** For an answer in a form that the contract does not know. */
export const unreadable = (origin: string) => new Problem("answer_refused", line`${origin} sent an answer that this client does not understand. Check that the client and the server are up to date.`, { sent: true });

const RULES: Record<string, string> = {
  path_not_utf8: "is not UTF-8", path_empty: "is empty", path_too_long: "is too long", path_control_character: "holds a control character",
  path_hidden_character: "holds a hidden character", path_backslash: "holds a backslash", path_absolute: "is absolute", path_drive_letter: "starts with a drive letter",
  path_empty_segment: "holds an empty part", path_dot_segment: "holds . or ..", path_segment_too_long: "has a part that is too long",
  path_reserved_character: "holds a character that Windows reserves", path_trailing_dot_or_space: "has a part that ends in a dot or a space",
  path_reserved_name: "holds a name that Windows reserves", path_not_nfc: "is not in Unicode form NFC", path_duplicate: "is there twice",
  path_file_and_folder: "is both a file and a folder", path_collision: "is the same file as another one on macOS and Windows",
  skill_file_missing: "SKILL.md is missing", skill_frontmatter_invalid: "SKILL.md needs frontmatter with a name (a-z, 0-9 and single hyphens, at most 64 characters) and a description (at most 1024 characters)",
  not_one_file: "it has to be exactly one file", file_in_folder: "the file must not be in a folder", not_text: "the file is not text", not_markdown: "the file name has to end in .md",
  not_mcp_json: "the file has to be JSON with mcpServers as its only key",
};
export const ruleText = (rule: string): Line => visible(RULES[rule] ?? rule);

/** What a rule of the contract refused, in words. `of` names the item or folder. */
function refusedText(error: Refused, of: string): Line {
  const { rule, path, paths, limit, max, actual } = error.details as { rule?: string; path?: string; paths?: (string | { path: string; rule: string })[]; limit?: string; max?: number; actual?: number };
  const names = (paths ?? []).map((p) => (typeof p === "string" ? p : `${p.path} ${ruleText(p.rule)}`));
  switch (error.code) {
    case "path_refused": return line`${of}: ${count(names.length, "path")} cannot be used: ${names.join("; ")}.`;
    case "junk_files": return line`${of} holds files of the system or of git: ${listed(names)}.`;
    case "kind_refused": return line`${of}: ${ruleText(rule!)}.`;
    case "limit_exceeded": return line`${of} is over the limit ${limit!}: ${actual!} of at most ${max!}${path ? `, in ${path}` : ""}.`;
    default: return line`${of} cannot be used: ${rule ?? error.code}${path ? ` (${path})` : ""}.`;
  }
}

/** Runs a rule of the contract and turns its refusal into a problem with words. */
export function ruled<T>(of: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    throw new Problem(error.code, refusedText(error, of), error.details);
  }
}

/** The rules of the server for the files of a version, before anything is sent. */
export function checkFiles(of: string, kind: Kind, files: FileContent[]): void {
  ruled(of, () => editFiles([], [], files));
  try {
    ruled(of, () => checkKind(kind, files));
  } catch (error) {
    const why = isProblem(error, "kind_refused") ? causeOf(String(error.details.rule), files) : null;
    throw why ? new Problem("kind_refused", line`${of}: ${why}.`, (error as Problem).details) : error;
  }
}
/** The one fault behind a rule that stands for several. Null when the text of the rule says it. */
function causeOf(rule: string, files: FileContent[]): string | null {
  const isSkill = rule === "skill_frontmatter_invalid";
  const data = (isSkill ? files.find((f) => f.path === "SKILL.md") : files[0])?.data ?? new Uint8Array();
  if (isSkill || rule === "not_text" || rule === "not_mcp_json") {
    const [name, form] = [isSkill ? "SKILL.md" : "the file", formOf(data)];
    if (form === "utf16") return `${name} is saved as UTF-16. Save it as UTF-8`;
    if (form === "mark") return `${name} starts with a byte order mark (BOM), which nobody sees. Save it as UTF-8 without BOM`;
  }
  const text = asText(data);
  if (text === null) return null;
  if (rule === "skill_frontmatter_invalid") {
    const [first, ...rest] = text.split(/\r?\n/);
    if (first !== "---" || readFrontmatter(text) !== null) return null;
    return rest.includes("---")
      ? "the frontmatter of SKILL.md cannot be read. A text with a colon in it needs quotes, and no name may be there twice"
      : "the frontmatter of SKILL.md has no end. Put a line with only --- after its last field";
  }
  if (rule !== "not_mcp_json" || !files[0].path.endsWith(".json")) return null;
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    // The message can hold a part of the file, so only the line is taken from it
    const at = /\(line (\d+)/.exec(String(error))?.[1];
    return `the file is not valid JSON${at ? `, near line ${at}` : ""}. JSON takes no comments, and no comma after the last entry`;
  }
}

const REASONS: Record<string, string> = { missing: "is missing", unknown: "is not a known field", type: "has the wrong type", value: "has a value that is not valid" };
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= 1000;
const MOST = 100;

/** What an answer of a server names beside its message: every field and every path, or null when that is nothing. The shape is not trusted. */
export function detailsText(code: string, details: Record<string, any>): Line | null {
  if (code === "request_too_large") {
    return details.limit === "requestBytes"
      ? line`The files together are too large for one upload, even when they are packed. Nothing was saved. Leave some out, or make two items of them.`
      : line`Nothing was saved. Make the texts of the request shorter.`;
  }
  const all = code === "invalid_request" ? details.fields : ["path_refused", "junk_files", "edit_refused"].includes(code) ? details.paths : null;
  const lines = (Array.isArray(all) ? all : []).flatMap((one: any): Line[] => {
    if (isText(one)) return [visible(one)];
    if (isText(one?.path)) return [isText(one.rule) ? line`${one.path} ${ruleText(one.rule)}` : visible(one.path)];
    if (!isText(one?.field) || !isText(one.reason)) return [];
    if (one.field === "body" && one.reason === "value") return [line`the request did not arrive whole or in time, so try again`];
    if (one.field === "body" && one.reason === "unknown") return [line`this request takes no body`];
    return [one.reason === "limit" ? line`${one.field} is over the limit${isText(one.limit) ? ` ${one.limit}` : ""}` : line`${one.field} ${REASONS[one.reason] ?? one.reason}`];
  });
  if (!lines.length) return null;
  const more = lines.length > MOST ? [line`and ${count(lines.length - MOST, "more problem")}`] : [];
  return line`${[...lines.slice(0, MOST), ...more].join("; ")}.`;
}

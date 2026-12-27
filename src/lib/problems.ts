import { LIMITS, type Limit } from "../../packages/core/src/limits";
import { HIDDEN } from "../../packages/core/src/paths";
import { bytes, count, number } from "./format";
import { codeOf, visible } from "./hidden";

// What a person reads when something is refused, and what to do about it. The
// codes are those of spec/errors.json, paths.json, kinds.json and archive.json.
// A name in such a text comes from a file or from somebody else, so it goes
// through `visible`.

const PATHS: Record<string, string> = {
  junk: "The operating system or git left this file. Leave it out.",
  path_not_utf8: "The name is not valid Unicode text.",
  path_empty: "The name is empty.",
  path_too_long: `The path is longer than ${number(LIMITS.pathBytes)} bytes.`,
  path_control_character: "The name holds a control character.",
  path_hidden_character: "The name holds a character that nobody sees, or an unusual space. Some emoji and some words have one inside. Choose a name without it.",
  path_backslash: "The name holds a backslash. Folders are separated by /.",
  path_absolute: "The path starts with /. Paths start inside the item.",
  path_drive_letter: "The path starts with a drive letter. Paths start inside the item.",
  path_empty_segment: "The path has an empty folder name, or ends with /.",
  path_dot_segment: "The path holds . or .. as a folder.",
  path_segment_too_long: `A name in the path is longer than ${number(LIMITS.pathSegmentBytes)} bytes.`,
  path_reserved_character: "Windows does not allow < > : \" | ? * in a name.",
  path_trailing_dot_or_space: "Windows does not allow a name that ends in a dot or a space.",
  path_reserved_name: "Windows keeps this name for a device.",
  path_not_nfc: "The name uses another Unicode form. Type it again.",
  path_duplicate: "Two files have this path.",
  path_file_and_folder: "A file and a folder have the same name.",
  path_collision: "Another name differs only in capitals or accents. On some computers they are one file.",
};
/** With the path it also says which character it is. */
export function pathText(rule: string, path = ""): string {
  const text = PATHS[rule] ?? "This path is not allowed.";
  const hidden = rule === "path_hidden_character" ? [...new Set(path)].filter((c) => HIDDEN.test(c)).map(codeOf) : [];
  return hidden.length ? text.replace("space.", `space: ${hidden.slice(0, 5).join(", ")}.`) : text;
}

/** A long path would push its own reason off the screen. */
function startOf(path: string): string {
  const all = [...path];
  return visible(all.length > 100 ? `${all.slice(0, 100).join("")}…` : path);
}

const RULES: Record<string, string> = {
  skill_file_missing: "A skill needs a file SKILL.md at the top, spelled exactly like that.",
  skill_frontmatter_invalid:
    "SKILL.md has to start with a block between two lines of ---, with a name and a description. The name has small letters from a to z, digits and single hyphens, at most 64 characters. The description has at most 1,024 characters.",
  not_one_file: "This kind takes exactly one file.",
  file_in_folder: "This kind takes one file without a folder.",
  not_text: "This kind takes a text file, and this one is not UTF-8 text.",
  not_markdown: "The file name has to end in .md.",
  not_mcp_json: "The file has to be JSON, end in .json, and hold only mcpServers.",
};
const ZIPS: Record<string, string> = {
  not_a_zip: "This is not a zip, or it is cut off.",
  broken: "The zip is damaged. Make it again.",
  encrypted: "The zip has a password. Make one without.",
  link: "The zip holds a link to another place. Replace it with the file itself.",
  special_file: "The zip holds something that is neither a file nor a folder.",
  unsupported_method: "The zip is packed in an unusual way. Make it again with the zip tool of your system.",
  duplicate_entry: "The zip holds two files with the same path.",
  size_mismatch: "A file in the zip has another size than the zip says. Make it again.",
};
export const ruleText = (rule: string) => RULES[rule] ?? ZIPS[rule] ?? "These files cannot be saved.";

const LIMIT: Partial<Record<Limit | "entries" | "bytes" | "folders" | "depth", (max: number, actual: number) => string>> = {
  filesPerVersion: (max, n) => `There are ${number(n)} files. An item can have at most ${max}.`,
  rawZipEntries: (max, n) => `The zip has ${number(n)} entries. A zip can have at most ${max}.`,
  unpackedBytesPerVersion: (max) => `The files are larger than ${bytes(max)} in total.`,
  storedBytesPerUser: (max) => `This does not fit in your ${bytes(max)} of storage. Delete old versions or items you do not need.`,
  itemsPerUser: (max) => `You have ${number(max)} items, which is the most one account can keep. Delete some first.`,
  collectionsPerUser: (max) => `You have ${max} collections, which is the most one account can keep. Delete an empty one first.`,
  tokensPerUser: (max) => `You have ${max} active tokens and read links, which is the most one account can have. Revoke some first.`,
  entries: (max) => `There are more than ${number(max)} files. Add fewer at a time.`,
  folders: (max) => `There are more than ${number(max)} folders and files. Add fewer at a time.`,
  depth: (max) => `There are more than ${number(max)} folders inside each other. Add one of the inner folders.`,
  bytes: (max) => `The files are larger than ${bytes(max)} in total. Add fewer files at a time.`,
};

const FIELDS: Record<string, string> = {
  name: "The name", description: "The description", note: "The note", confirm: "The confirmation", expiresInDays: "The number of days",
  repositoryPath: "The folder in the repository", repositoryRoot: "The repository", q: "The search", code: "The code", signupOpen: "Sign-up",
};
type Field = { field: string; reason: string; limit?: string };
function fieldText({ field, reason, limit = "" }: Field): string {
  if (field === "body" && reason === "value") return `The server did not get the whole request, so nothing was saved. It waits ${LIMITS.uploadSeconds / 60} minutes for files. Check your connection and try again.`;
  if (field === "archive" && reason === "missing") return "The files did not arrive, so nothing was saved. Try again.";
  // Where it stands, unless its name says that already
  const last = field.split(".").at(-1)!;
  const known = FIELDS[last];
  const at = visible(field);
  const name = !known ? `The field ${at}` : /^(meta\.)?\w+$/.test(field) ? known : `${known} (${at})`;
  if (reason === "unknown") return `The server does not know the field ${at}. Reload the page and try again.`;
  if (reason === "limit") {
    const max: number | undefined = LIMITS[limit as Limit];
    const unit = /(Characters|Bytes)$/.exec(limit)?.[0].toLowerCase();
    return max === undefined ? `${name} is too long or too large.` : `${name} is ${unit ? "longer" : "more"} than ${number(max)}${unit ? ` ${unit}` : ""}.`;
  }
  if (reason === "missing") return `${name} is missing.`;
  if (last === "name") return `${name} is empty, or it holds a tab or another control character. Type it again.`;
  if (last === "repositoryPath") return `${name} has a name that only the operating system or git uses, such as .git. Choose another one.`;
  return `${name} is not valid.`;
}

/** Whether a login is closed because somebody let the terminal in. */
export const wasApproved = (reason: unknown) => reason === "approved" || reason === "collected";
const CLOSED: Record<string, string> = {
  expired: `Its ${LIMITS.cliLoginMinutes} minutes are over.`,
  denied: "It was denied.",
  too_many_tries: "The code was wrong too many times.",
};

export type Details = Record<string, any> | undefined;

/** `offline`, `unclear`, `link_gone`, `stopped`, `draft_stays`, `drafts_left`, `draft_not_kept` and `still_signed_in` are no codes of the server. */
const TEXTS: Record<string, string | ((d: NonNullable<Details>) => string)> = {
  offline: "The server did not answer. Check your connection and try again. Nothing on this page is lost.",
  unclear: (d) => d.text ?? "The server's answer got lost, so it is not clear whether this was done. Check in another tab before you try again.",
  link_gone: "This read link does not work. It is mistyped or cut off, has expired, or was revoked. If it is the one that you got, ask the person who sent it for a new one.",
  still_signed_in: "The server did not sign you out. Try again.",
  sign_in_required: "You are signed out. Sign in again in another tab, then try again here.",
  invalid_credential: "You are signed out. Sign in again in another tab, then try again here.",
  other_account: (d) => `${d.who ? `${visible(d.who)} is signed in here now` : "Someone else is signed in here now"}, and this page ${d.guest ? "was opened before that. Nothing was sent. Reload the page to see what this account can see" : "belongs to another account. Nothing was sent. What you wrote is still here. Sign in with the first account again in another tab, then try again here"}.`,
  draft_not_kept: "This browser cannot keep what you have here, so save or discard it first.",
  draft_stays: "This browser could not delete the draft, so it would come back later. Try again.",
  drafts_left: "You are signed out, but this browser could not delete your drafts, so they may still be here. Try again to remove them. If it fails again, delete the data of this site in the settings of the browser.",
  origin_refused: "You opened this page at an address that the server does not know. Use its usual address.",
  publishing_off: "Your account cannot publish. An admin of this server can allow it.",
  not_found: (d) => d.text ?? "It no longer exists, or you do not have access to it. Reload the page to see what is there now.",
  version_conflict: "Someone saved a newer version. Reload the page to see it.",
  changed_since_read: "This has changed since you opened it. Reload the page to see it.",
  review_required: "Everyone will see these files. Look at them first.",
  review_outdated: "Something changed while you looked at it, so nothing was published. Look once more at what is there now.",
  collection_not_empty: (d) => `The collection still holds ${count(d.itemCount, "item")}. Move or delete ${d.itemCount === 1 ? "it" : "them"} first.`,
  current_version: "The current version cannot be deleted. Save a new one first, or delete the item.",
  login_closed: (d) => wasApproved(d.reason) ? "This login was already approved. Go back to the terminal. You can revoke its token in the settings." : `This login is closed. ${CLOSED[d.reason] ?? ""} Start again in the terminal.`,
  request_too_large: (d) =>
    d.limit === "jsonRequestBytes" ? `This is more than the ${bytes(d.max)} that one request can have. Send less at a time.`
      : d.max ? `The files are larger than ${bytes(d.max)} in total.` : "This is larger than the server accepts at once. Send less at a time.",
  stopped: "You stopped the wait. What is not saved yet is still here.",
  invalid_request: (d) => d.fields.map(fieldText).join(" "),
  limit_exceeded: (d) => LIMIT[d.limit as Limit]?.(d.max, d.actual) ?? `This goes over a limit: ${number(d.actual)}, and at most ${number(d.max)} are allowed.`,
  path_refused: (d) => d.paths.map((p: { path: string; rule: string }) => `${/too_long$/.test(p.rule) ? startOf(p.path) : visible(p.path)}: ${pathText(p.rule, p.path)}`).join(" "),
  archive_refused: (d) => `${d.path ? `${visible(d.path)}: ` : ""}${ruleText(d.rule)}`,
  junk_files: (d) => `Remove what the system or git created: ${d.paths.map(visible).join(", ")}`,
  kind_refused: (d) => ruleText(d.rule),
  edit_refused: "The list of deleted files does not match the version. Reload the page.",
  personal_collection: "Personal cannot be renamed, published, deleted or given a read link.",
  scope_widened: "This is more than the terminal asked for.",
  wrong_code: (d) => `The code is wrong. ${d.triesLeft === 1 ? "One try is" : `${d.triesLeft} tries are`} left.`,
  rate_limited: (d) => `Too many requests. Wait ${count(d.retryAfterSeconds, "second")} and try again.`,
  internal: "The server failed. Try again in a moment.",
  unavailable: "The server is not ready. Try again in a minute.",
  instance_full: "This server is out of storage. Tell the operator.",
};

export function explain(code: string, details?: Details): string {
  const text = TEXTS[code] ?? "Something went wrong. Look at what is there before you try again.";
  return typeof text === "string" ? text : text(details ?? {});
}

import spec from "../../../spec/findings.json";
import { asText, readFrontmatter, type Kind } from "./kinds";
import { byBytes, type FileContent } from "./paths";

// The facts that a review shows, as spec/findings.json defines them. A fact is
// no verdict, and the text that matched is never repeated. Pages run this in the
// browser too, before an upload.

export type Finding = { path: string; line: number | null; fact: string };
/** An item as a person saw it. Every change of its texts moves `updatedAt`, and every change of its files both. */
export type ItemState = { itemId: string; version: number; updatedAt: string };
export type Facts = {
  files: { path: string; size: number; executable: boolean }[];
  findings: Finding[];
};
/** Everything of one item that becomes public. */
export type Review = Facts & {
  itemId: string | null;
  version: number | null;
  updatedAt: string | null;
  name: string;
  description: string | null;
};

const HIDDEN = new RegExp(spec.hiddenInText, "u");
const SHELL = new RegExp(spec.shellLine);
const SECRETS = spec.secretPatterns.map((pattern) => new RegExp(pattern));
const SECRET_NAMES = spec.secretNames.map((pattern) => new RegExp(pattern));
const NO_SECRET_NAMES = new RegExp(spec.noSecretNames);
const HEAD = new RegExp(spec.frontmatterStart);
const LINES = /\r\n|\r|\n/;
/** The lines that a finding counts. */
export const linesOf = (text: string): string[] => text.split(LINES);

/** Whether a line of the text looks like a password or a key. */
export const holdsSecret = (text: string): boolean => linesOf(text).some((line) => SECRETS.some((secret) => secret.test(line)));

const has = (value: unknown, key: string) => typeof value === "object" && value !== null && Object.hasOwn(value, key);

/** For valid JSON only, where a backslash stands in strings alone. */
const quotes = (json: string) => json.replace(/\\./g, "").split('"').length;

/** Also when another program may read more in the file than this one: no JSON, no list of servers, or a key that stands twice, of which `JSON.parse` keeps one. */
function runsServer(kind: Kind, text: string): boolean {
  if (kind !== "mcp") return false;
  try {
    const value = JSON.parse(text);
    const servers = value.mcpServers;
    if (typeof servers !== "object" || servers === null || Array.isArray(servers) || quotes(text) !== quotes(JSON.stringify(value))) return true;
    return Object.values(servers).some((server) => has(server, "command"));
  } catch {
    return true;
  }
}

/** The frontmatter of a Markdown file. `unclear` when another program may see another one in it than this reader does. */
function frontmatterOf(text: string): { value: unknown; unclear: boolean } {
  if (!HEAD.test(text)) return { value: null, unclear: false };
  const head = readFrontmatter(text);
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
  const lone = lines.slice(0, end + 1).some((line) => line.includes("\r"));
  return { value: head?.value, unclear: !head || lone || has(head.value, "<<") };
}

function findingsOf(kind: Kind, { path, data, executable }: FileContent): Finding[] {
  const out: Finding[] = [];
  const add = (fact: string, found: boolean, line: number | null = null) => {
    if (found) out.push({ path, line, fact });
  };
  // Editors on Windows put a byte order mark in front. It hides nothing there
  const text = asText(data)?.replace(/^\ufeff/, "") ?? null;
  add("binary", text === null);
  add("executable", executable);
  const name = path.toLowerCase();
  const { value: head, unclear } = frontmatterOf(text !== null && name.endsWith(".md") ? text : "");
  add("hook", has(head, "hooks"));
  add("mcp_command", has(head, "mcpServers") || has(head, "mcp-servers") || (text !== null && runsServer(kind, text)));
  add("unclear_frontmatter", unclear);
  add("secret_file_name", SECRET_NAMES.some((secret) => secret.test(name)) && !NO_SECRET_NAMES.test(name));
  add("script", spec.scriptEndings.some((ending) => name.endsWith(ending)) || (text?.startsWith("#!") ?? false));
  const ends = text?.match(new RegExp(LINES, "g")) ?? [];
  if (text !== null) linesOf(text).forEach((line, i) => {
    add("hidden_character", HIDDEN.test(line) || ends[i] === "\r", i + 1);
    add("secret_like_text", SECRETS.some((secret) => secret.test(line)), i + 1);
    add("shell_line", SHELL.test(line), i + 1);
  });
  return out.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || byBytes(a.fact, b.fact));
}

/** The whole version that would become public. Whole-file facts come first per file, then line by line, both by name. */
export function reviewOf<T extends object>(kind: Kind, files: FileContent[], from: T): T & Facts {
  const sorted = [...files].sort((a, b) => byBytes(a.path, b.path));
  return {
    ...from,
    files: sorted.map(({ path, data, executable }) => ({ path, size: data.length, executable })),
    findings: sorted.flatMap((file) => findingsOf(kind, file)),
  };
}

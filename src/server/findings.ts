import spec from "../../spec/findings.json";
import { asText, frontmatter, type Kind } from "../../packages/core/src/kinds";
import { byBytes, type FileContent } from "../../packages/core/src/paths";

// The facts that a review shows, as spec/findings.json defines them. A fact is
// no verdict, and the text that matched is never repeated. Pages run this in the
// browser too, before an upload.

export type Finding = { path: string; line: number | null; fact: string };
export type Review = {
  itemId: string | null;
  version: number | null;
  files: { path: string; size: number; executable: boolean }[];
  findings: Finding[];
};

const HIDDEN = new RegExp(spec.hiddenInText, "u");
const SHELL = new RegExp(spec.shellLine);
const SECRETS = spec.secretPatterns.map((pattern) => new RegExp(pattern));

const has = (value: unknown, key: string) => typeof value === "object" && value !== null && Object.hasOwn(value, key);

function runsServer(kind: Kind, text: string): boolean {
  if (kind !== "mcp") return false;
  try {
    return Object.values(JSON.parse(text).mcpServers as object).some((server) => has(server, "command"));
  } catch {
    return false;
  }
}

function findingsOf(kind: Kind, { path, data, executable }: FileContent): Finding[] {
  const out: Finding[] = [];
  const add = (fact: string, found: boolean, line: number | null = null) => {
    if (found) out.push({ path, line, fact });
  };
  const text = asText(data);
  add("binary", text === null);
  add("executable", executable);
  const head = text !== null && path.endsWith(".md") ? frontmatter(text) : null;
  add("hook", has(head, "hooks"));
  add("mcp_command", has(head, "mcpServers") || has(head, "mcp-servers") || (text !== null && runsServer(kind, text)));
  const name = path.toLowerCase();
  add("script", spec.scriptEndings.some((ending) => name.endsWith(ending)) || (text?.startsWith("#!") ?? false));
  text?.split(/\r\n|\n/).forEach((line, i) => {
    add("hidden_character", HIDDEN.test(line), i + 1);
    add("secret_like_text", SECRETS.some((secret) => secret.test(line)), i + 1);
    add("shell_line", SHELL.test(line), i + 1);
  });
  return out;
}

/** The whole version that would become public. Whole-file facts come first per file, then line by line, both by name. */
export function reviewOf(kind: Kind, files: FileContent[], from: { itemId: string | null; version: number | null }): Review {
  const sorted = [...files].sort((a, b) => byBytes(a.path, b.path));
  return {
    ...from,
    files: sorted.map(({ path, data, executable }) => ({ path, size: data.length, executable })),
    findings: sorted.flatMap((file) => findingsOf(kind, file)),
  };
}

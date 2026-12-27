import { isScalar, parseDocument, visit } from "yaml";
import spec from "../../../spec/kinds.json";
import { LIMITS } from "./limits";
import { decodeUtf8, type FileContent } from "./paths";
import { Refused } from "./refused";

// Written out, because a published type cannot read a JSON file. The type check fails if the two differ.
export type Kind = "skill" | "instructions" | "agent" | "mcp";
type Same<A, B> = [A, B] extends [B, A] ? true : never;
true satisfies Same<Kind, keyof typeof spec.kinds>;

/** The text of a file, or null when it is not UTF-8 or holds a NUL character. */
export function asText(data: Uint8Array): string | null {
  const text = decodeUtf8(data);
  return text === null || text.includes("\0") ? null : text;
}

/** Why a text can look right and still not be read: it starts with the byte order mark of UTF-8, or it is UTF-16. */
export const formOf = ([a, b, c]: Uint8Array): "mark" | "utf16" | null =>
  a === 0xef && b === 0xbb && c === 0xbf ? "mark" : (a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff) ? "utf16" : null;

/** What the YAML between the first two `---` lines holds. Null without such lines, or when it breaks `frontmatter` of kinds.json. */
export const frontmatter = (text: string): unknown => readFrontmatter(text)?.value ?? null;

/** The same, and an empty frontmatter is not the same as none. */
export function readFrontmatter(text: string): { value: unknown } | null {
  const lines = text.split("\n");
  const isEnd = (line: string) => line === "---" || line === "---\r";
  const end = lines.findIndex((line, i) => i > 0 && isEnd(line));
  if (!isEnd(lines[0]) || end < 0) return null;
  const body = lines.slice(1, end).map((line) => `${line}\n`).join("");
  if (new TextEncoder().encode(body).length > spec.frontmatterBytes) return null;
  try {
    // `uniqueKeys` compares each key with every other one, and does not see through quotes and aliases
    const doc = parseDocument(body, { version: "1.2", schema: "core", logLevel: "error", uniqueKeys: false, prettyErrors: false });
    let good = doc.errors.length === 0;
    visit(doc, {
      Alias: () => { good = false; return visit.BREAK; },
      Map: (_, { items }) => {
        const keys = items.map(({ key }) => (isScalar(key) ? key.value : null));
        if (keys.every((key) => typeof key === "string") && new Set(keys).size === keys.length) return;
        good = false;
        return visit.BREAK;
      },
    });
    return good ? { value: doc.toJS() } : null;
  } catch {
    return null;
  }
}

/** The name and the description in the frontmatter of a file, when they are texts. */
export function headOf(file: FileContent): { name?: string; description?: string } {
  const head = frontmatter(asText(file.data) ?? "") as { name?: unknown; description?: unknown } | null;
  return { ...(typeof head?.name === "string" && { name: head.name }), ...(typeof head?.description === "string" && { description: head.description }) };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function skillHead(files: FileContent[]): boolean {
  const head = frontmatter(asText(files.find((f) => f.path === "SKILL.md")!.data) ?? "");
  if (!isObject(head) || typeof head.name !== "string" || typeof head.description !== "string") return false;
  const characters = [...head.description].length;
  return (
    new RegExp(spec.skillName).test(head.name) && head.name.length <= spec.skillNameCharacters &&
    characters > 0 && characters <= LIMITS.descriptionCharacters
  );
}

function mcpJson({ path, data }: FileContent): boolean {
  try {
    const value: unknown = JSON.parse(asText(data)!);
    return path.endsWith(".json") && isObject(value) && Object.keys(value).join() === "mcpServers" && isObject(value.mcpServers);
  } catch {
    return false;
  }
}

/** Whether the files break the rule. A rule may count on the rules before it. */
const BROKEN: Record<string, (files: FileContent[]) => boolean> = {
  skill_file_missing: (files) => !files.some((f) => f.path === "SKILL.md"),
  skill_frontmatter_invalid: (files) => !skillHead(files),
  not_one_file: (files) => files.length !== 1,
  file_in_folder: ([file]) => file.path.includes("/"),
  not_text: ([file]) => asText(file.data) === null,
  not_markdown: ([file]) => !file.path.endsWith(".md"),
  not_mcp_json: ([file]) => !mcpJson(file),
};

/** The first rule of kinds.json that the files of a version break, or null. */
export const kindRule = (kind: Kind, files: FileContent[]): string | null =>
  spec.kinds[kind].rules.find((rule) => BROKEN[rule](files)) ?? null;

export function checkKind(kind: Kind, files: FileContent[]): void {
  const rule = kindRule(kind, files);
  if (rule) throw new Refused("kind_refused", { kind, rule });
}

import { parse } from "yaml";
import spec from "../../../spec/kinds.json";
import { LIMITS } from "./limits";
import { asPath, type FileContent } from "./paths";
import { Refused } from "./refused";

export type Kind = keyof typeof spec.kinds;

/** The text of a file, or null when it is not UTF-8 or holds a NUL character. */
export function asText(data: Uint8Array): string | null {
  const text = asPath(data);
  return text === null || text.includes("\0") ? null : text;
}

/** What the YAML between the first two `---` lines holds. Null without such lines, or when it is not YAML. */
export function frontmatter(text: string): unknown {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) return null;
  try {
    return parse(lines.slice(1, end).join("\n"), { version: "1.2", schema: "core", logLevel: "error" });
  } catch {
    return null;
  }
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

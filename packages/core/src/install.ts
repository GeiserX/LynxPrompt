import spec from "../../../spec/install-paths.json";
import kinds from "../../../spec/kinds.json";
import type { Kind } from "./kinds";
import { isJunk, pathKey, pathRule } from "./paths";

export type Place = "project" | "user" | "user on Windows";

type Group = { kind: string; project: string[]; user: string[]; userOnWindows?: string[] };
const GROUPS: Group[] = Object.values(spec.agents).flatMap((agent) => agent.groups as Group[]);

const literal = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** The patterns of install-paths.json as one expression. `<name>` never matches without a skill name. */
function matches(pattern: string, path: string, skill?: string): boolean {
  if (pattern.includes("<name>") && skill === undefined) return false;
  if (pattern.includes("**/") && path.split("/").slice(0, -1).some((s) => pathKey(s) === "node_modules")) return false;
  const source = pattern
    .split(/(<name>|\*\*\/|\/\*\*$|\*)/)
    .map((part) => ({ "<name>": literal(skill ?? ""), "**/": "(?:(?!\\.)[^/]+/)*", "/**": "/.+", "*": "[^/]+" })[part] ?? literal(part))
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

/** Whether a client may write this path for an item of this kind. `skill` is the name in the frontmatter. */
export function mayInstall(place: Place, kind: Kind, path: string, skill?: string): boolean {
  // `~/` and `%APPDATA%/` stand in front of every place of a person, and of none in a project
  const relative = path.replace(/^(~|%APPDATA%)\//, "");
  if ((relative === path) !== (place === "project")) return false;
  if (pathRule(relative) !== null || isJunk(relative)) return false;
  if (skill !== undefined && !(new RegExp(kinds.skillName).test(skill) && skill.length <= kinds.skillNameCharacters)) return false;
  if (place !== "project" && (kind === "mcp" || path.startsWith("~/.claude/skills/synced/"))) return false;
  const patterns = (g: Group) =>
    place === "project" ? g.project : place === "user" ? g.user : [...g.user, ...(g.userOnWindows ?? [])];
  return GROUPS.some((g) => g.kind === kind && patterns(g).some((p) => matches(p, path, skill)));
}

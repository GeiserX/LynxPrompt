import spec from "../../../spec/install-paths.json";
import kinds from "../../../spec/kinds.json";
import type { Kind } from "./kinds";
import { isJunk, pathKey, pathRule } from "./paths";

export type Place = "project" | "user" | "user on Windows";

/** What a program does with the files of a group. */
export type What = "skill" | "instructions" | "command" | "agent" | "mcp";
type Group = { kind: Kind; what: What; project: string[]; user: string[]; userOnWindows?: string[] };
const patternsOf = (g: Group, place: Place) =>
  place === "project" ? g.project : place === "user" ? g.user : [...g.user, ...(g.userOnWindows ?? [])];

export type Agent = { name: string; patterns(place: Place, kind: Kind): { what: What; pattern: string }[] };
/** Every agent by its key in install-paths.json, with the patterns in the order of the file. */
export const AGENTS = new Map<string, Agent>(Object.entries(spec.agents).map(([key, { name, groups }]) => [key, {
  name,
  patterns: (place, kind) => (groups as Group[]).filter((g) => g.kind === kind).flatMap((g) => patternsOf(g, place).map((pattern) => ({ what: g.what, pattern }))),
}]));

// Any folders and one fixed name: agents read such a file as plain instructions wherever it stands
const OWN_FILE = /^\*\*\/[^/*<]+$/;
const NOT_BELOW = new Set(spec.ownFile.notBelow);

const literal = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** The patterns of install-paths.json as one expression. `<name>` never matches without a skill name. */
export function matches(pattern: string, path: string, skill?: string): boolean {
  if (pattern.includes("<name>") && skill === undefined) return false;
  const anyFolders = OWN_FILE.test(pattern) ? "((?:[^/]+/)*)" : "((?:(?!\\.)[^/]+/)*)";
  const source = pattern
    .split(/(<name>|\*\*\/|\/\*\*$|\*)/)
    .map((part) => ({ "<name>": literal(skill ?? ""), "**/": anyFolders, "/**": "/.+", "*": "[^/]+" })[part] ?? literal(part))
    .join("");
  const folders = new RegExp(`^${source}$`).exec(path)?.slice(1).flatMap((found) => found.split("/").slice(0, -1).map(pathKey));
  if (!folders || folders.includes("node_modules")) return false;
  const hidden = folders.findIndex((f) => f.startsWith("."));
  return hidden < 0 || !folders.slice(hidden).some((f) => NOT_BELOW.has(f));
}

/** Programs run what lies in the later ones, so a path in two groups counts as the later one. */
const CAUTION: What[] = ["instructions", "skill", "command", "agent", "mcp"];

/** The group that takes this path for an item of this kind, or null when no client may write it. `skill` is the name in the frontmatter. */
export function whatOf(place: Place, kind: Kind, path: string, skill?: string): What | null {
  // `~/` and `%APPDATA%/` stand in front of every place of a person, and of none in a project
  const relative = path.replace(/^(~|%APPDATA%)\//, "");
  if ((relative === path) !== (place === "project")) return null;
  if (pathRule(relative) !== null || isJunk(relative)) return null;
  if (skill !== undefined && !(new RegExp(kinds.skillName).test(skill) && skill.length <= kinds.skillNameCharacters)) return null;
  if (place !== "project" && (kind === "mcp" || path.startsWith("~/.claude/skills/synced/"))) return null;
  const found = [...AGENTS.values()].flatMap((agent) => agent.patterns(place, kind)).filter(({ pattern }) => matches(pattern, path, skill));
  return found.reduce<What | null>((most, { what }) => (most && CAUTION.indexOf(most) >= CAUTION.indexOf(what) ? most : what), null);
}

/** Whether a client may write this path for an item of this kind. */
export const mayInstall = (place: Place, kind: Kind, path: string, skill?: string): boolean => whatOf(place, kind, path, skill) !== null;

/** The place in a project that a client proposes for a single file when the server names none, as `defaults` in install-paths.json says. Null when there is none. */
export function proposePlace(kind: Kind, file: string): string | null {
  // The file of an MCP config has one name there, whatever it is called here
  if (kind === "mcp") return ".mcp.json";
  const folders = { skill: [], agent: [".claude/agents"], instructions: ["", ...spec.defaults.unknownInstructions.folders] }[kind];
  return folders.map((folder) => (folder ? `${folder}/${file}` : file)).find((path) => mayInstall("project", kind, path)) ?? null;
}

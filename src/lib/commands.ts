import { matches, mayInstall, proposePlace } from "../../packages/core/src/install";
import type { Kind } from "../../packages/core/src/kinds";
import spec from "../../spec/install-paths.json";

// Every command that a page shows, in one place. They run in sh, PowerShell and
// cmd alike, except the one for programs: no variables in front, and quotes only where a shell needs them.
// The settings of the server refuse an address that a shell could read as more.

const word = (text: string) => (/^[\w.:/-]+$/.test(text) ? text : `"${text}"`);

export const login = (origin: string) => `npx lynxprompt login --server ${word(origin)}`;
/** For a program that is no client of ours, as the usage page shows it. The only one that needs a variable, so that nobody pastes a token into it. */
export const askItems = (origin: string) => `curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" "${origin}/api/v2/items"`;
/** By the address of its page, so the command itself says which server it means. */
export const pull = (origin: string, collection: string, item?: string, more = "") =>
  `npx lynxprompt pull ${word(`${origin}/c/${collection}${item ? `/${item}` : ""}`)}${more}`;
/** For somebody without an account: everything that the link opens, or one item of it. */
export const pullShared = (origin: string, secret: string, item?: string) => `npx lynxprompt pull "${origin}/share#${secret}"${item ? ` ${item}` : ""}`;

type Placed = { kind: Kind; /** The name of its only file. A skill has its own. */ file: string; repositoryPath?: string | null };

/** The place that the client takes in a project when nobody names one. Null when there is none. */
function placeOf({ kind, file, repositoryPath }: Placed): string | null {
  if (typeof repositoryPath !== "string") return proposePlace(kind, file);
  const path = repositoryPath ? `${repositoryPath}/${file}` : file;
  return mayInstall("project", kind, path) ? path : null;
}

/** Whether `pull` knows where the item goes in a project. Otherwise it asks for a path, and a page offers only the download. */
export const hasPlace = (item: Placed): boolean => item.kind === "skill" || placeOf(item) !== null;

/** File names that an agent looks for. A page names them to a person whose file has another one. */
const NAMES: Record<Kind, string[]> = { skill: [], instructions: ["AGENTS.md", "CLAUDE.md", "GEMINI.md"], agent: ["reviewer.md"], mcp: [".mcp.json"] };

/** For a sentence about another name: the ones that work where the item goes, or nothing when no name does. */
export function suchAs(item: Placed): string {
  const names = NAMES[item.kind].filter((file) => hasPlace({ ...item, file }));
  return names.length ? `, such as ${names.join(", ").replace(/, (?=[^,]*$)/, " or ")}` : "";
}

/** Where the files of the zip belong in a project: the folder of a skill and the one that Claude Code reads, or the place of the only file. */
export function byHand(item: Placed, skill: string): string[] {
  if (item.kind !== "skill") return [placeOf(item) ?? []].flat();
  const { always, whenPresent } = spec.defaults.skill;
  return [always, whenPresent["claude-code"]].map((pattern) => pattern.replace("<name>/**", () => skill)).filter((folder) => mayInstall("project", "skill", `${folder}/SKILL.md`, skill));
}

/** What `pull` needs to install the item for every project of a person, or null when there is no such place. */
export function everywhere(item: Placed): string | null {
  if (item.kind === "skill") return " -g";
  const place = item.kind === "agent" ? placeOf(item) : null;
  if (!place) return null;
  // The agent that reads it in a project
  const found = Object.entries(spec.agents).find(([, { groups }]) => groups.some((g) => g.kind === "agent" && g.user.length > 0 && g.project.some((pattern) => matches(pattern, place))));
  return found ? ` -g --for ${found[0]}` : null;
}

import { mayInstall } from "../../packages/core/src/install";
import type { Kind } from "../../packages/core/src/kinds";
import spec from "../../spec/install-paths.json";

// Every command that a page shows, in one place. They run in sh, PowerShell and
// cmd alike: no variables in front, and quotes only where a shell needs them.
// The settings of the server refuse an address that a shell could read as more.

const word = (text: string) => (/^[\w.:/-]+$/.test(text) ? text : `"${text}"`);

export const login = (origin: string) => `npx lynxprompt login --server ${word(origin)}`;
/** By the address of its page, so the command itself says which server it means. */
export const pull = (origin: string, collection: string, item?: string, more = "") =>
  `npx lynxprompt pull ${word(`${origin}/c/${collection}${item ? `/${item}` : ""}`)}${more}`;
/** For somebody without an account: everything that the link opens, or one item of it. */
export const pullShared = (origin: string, secret: string, item?: string) => `npx lynxprompt pull "${origin}/share#${secret}"${item ? ` ${item}` : ""}`;

type Placed = { kind: Kind; /** The name of its only file. A skill has its own. */ file: string; repositoryPath?: string | null };

/** The place that the client takes in a project when nobody names one, as `defaults` in install-paths.json says. Null when there is none. */
function placeOf({ kind, file, repositoryPath }: Placed): string | null {
  const folders = { skill: [], mcp: [""], agent: [".claude/agents"], instructions: ["", ...spec.defaults.unknownInstructions.folders] }[kind];
  // The file of an MCP config has one name there, whatever it is called here
  const name = kind === "mcp" && typeof repositoryPath !== "string" ? ".mcp.json" : file;
  const paths = (typeof repositoryPath === "string" ? [repositoryPath] : folders).map((folder) => (folder ? `${folder}/${name}` : name));
  return paths.find((path) => mayInstall("project", kind, path)) ?? null;
}

/** Whether `pull` knows where the item goes in a project. Otherwise it asks for a path, and a page offers only the download. */
export const hasPlace = (item: Placed): boolean => item.kind === "skill" || placeOf(item) !== null;

/** What `pull` needs to install the item for every project of a person, or null when there is no such place. */
export function everywhere(item: Placed): string | null {
  if (item.kind === "skill") return " -g";
  const place = item.kind === "agent" ? placeOf(item) : null;
  if (!place) return null;
  // The agent that reads it in a project
  const found = Object.entries(spec.agents).find(([, { groups }]) => groups.some((g) => g.kind === "agent" && g.user.length > 0 && g.project.some((pattern) => place.startsWith(pattern.slice(0, pattern.indexOf("*"))))));
  return found ? ` -g --for ${found[0]}` : null;
}

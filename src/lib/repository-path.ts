import { mcpConfigForPath } from "../../packages/shared/src/mcp";
import { SUBAGENT_DIRECTORIES } from "../../packages/shared/src/agent-assets";
import { COMMANDS, EXTRA_RULE_FILES, PLATFORMS } from "../../packages/shared/src/platforms";
import { cleanRepositoryPath } from "../../packages/shared/src/repository-path";

/**
 * Clean a blueprint's repository path (where `lynxp pull` writes the file).
 * Returns null for an empty or unsafe path; the CLI applies the same rules.
 */
export const sanitizeRepositoryPath = cleanRepositoryPath;

/** Why a path from a request cannot be stored, or null when it can or none was given. */
export function repositoryPathError(path: unknown): string | null {
  const none = path === undefined || path === null || (typeof path === "string" && !path.trim());
  return none || cleanRepositoryPath(path)
    ? null
    : "Repository path must be a relative path to a file inside the repository, and not in a .git folder or .github/workflows";
}

// Folders whose every file is one rule or command: the folder and the file's
// extensions (a rules folder takes .md and .mdc)
const TOOL_FOLDERS: { folder: string; extensions: string[] }[] = [
  ...COMMANDS.map((c) => ({ folder: `${c.directory}/`, extensions: [c.extension] })),
  ...PLATFORMS.flatMap((p) =>
    [p.rulesDirectory, ...(p.otherFiles ?? [])]
      .filter((f): f is string => Boolean(f?.endsWith("/")))
      .map((folder) => ({ folder, extensions: [".md", ".mdc"] }))
  ),
];

// A tool's own file: at a fixed path (".junie/AGENTS.md") or with a fixed
// name wherever it sits ("CRUSH.md"). Fixed paths first, so .junie/AGENTS.md
// stays Junie's rather than becoming AGENTS.md.
const TOOL_FILES: string[] = [
  ...new Set([
    ...PLATFORMS.filter((p) => !p.isCommand).flatMap((p) => [...(p.otherFiles ?? []), p.file]),
    ...EXTRA_RULE_FILES.map((f) => f.path),
  ]),
]
  .filter((f) => !f.endsWith("/"))
  .sort((a, b) => Number(b.includes("/")) - Number(a.includes("/")));

/**
 * The part of a repository path that a reader who is neither the owner nor on
 * the blueprint's team may see. The folders in front of a tool's own file can
 * name the owner's projects, so they are dropped. The tool part is kept,
 * because the web download and `lynxp pull` need it to know where the content
 * goes and in which format: an MCP config (".gemini/settings.json"), a
 * subagent file (".codex/agents/reviewer.toml"), a command or rule in a
 * tool's folder (".gemini/commands/deploy.toml"), or a tool's own file
 * ("CRUSH.md"). Every other path is hidden; readers then get the file the
 * blueprint's type defaults to. A stored path goes through the same rules as a
 * new one, because older rows were saved under looser rules.
 */
export function publicRepositoryPath(path: string | null | undefined): string | null {
  const p = cleanRepositoryPath(path);
  if (!p) return null;
  const mcp = mcpConfigForPath(p);
  if (mcp) return mcp.file;
  const slash = p.lastIndexOf("/");
  const parent = p.slice(0, slash).toLowerCase();
  const file = p.slice(slash + 1);
  const lowerFile = file.toLowerCase();
  for (const { directory, extensions } of SUBAGENT_DIRECTORIES) {
    if (parent !== directory && !parent.endsWith(`/${directory}`)) continue;
    if (extensions.some((e) => lowerFile.endsWith(e) && file.length > e.length)) {
      return `${directory}/${file}`;
    }
  }
  const lower = `/${p.toLowerCase()}`;
  for (const { folder, extensions } of TOOL_FOLDERS) {
    const at = lower.indexOf(`/${folder.toLowerCase()}`);
    if (at < 0) continue;
    // Subfolders inside the tool's folder stay, so two rules never share a path
    if (extensions.some((e) => lowerFile.endsWith(e) && file.length > e.length)) return `${folder}${p.slice(at + folder.length)}`;
  }
  for (const own of TOOL_FILES) {
    if (own.includes("/") ? lower.endsWith(`/${own.toLowerCase()}`) : file === own) return own;
  }
  return null;
}

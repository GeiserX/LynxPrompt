// What the last 4.x release showed to everyone for the repository path of a
// public blueprint: `publicRepositoryPath` in tests/4x/repository-path.ts, with
// the tables it read written out. A frozen copy: it says what was public
// before, so it never changes, also not when 4.x itself is gone.

const MCP_FILES = [
  ".kiro/settings/mcp.json", ".agents/mcp_config.json", ".devin/mcp_config.json", ".augment/settings.json", ".gemini/settings.json",
  ".junie/mcp/mcp.json", ".kimi-code/mcp.json", ".qwen/settings.json", ".zed/settings.json", ".amp/settings.json", ".codex/config.toml",
  ".factory/mcp.json", ".vibe/config.toml", ".cursor/mcp.json", ".vscode/mcp.json", ".github/mcp.json", ".warp/.mcp.json", "firebender.json",
  ".trae/mcp.json", ".roo/mcp.json", "opencode.json", ".pi/mcp.json", "kilo.jsonc", ".mcp.json",
];

const AGENT_FOLDERS: [folder: string, endings: string[]][] = [
  [".claude/agents", [".md"]], [".agents/agents", [".md"]], [".github/agents", [".agent.md"]], [".codex/agents", [".toml"]],
  [".cursor/agents", [".md"]], [".gemini/agents", [".md"]], [".opencode/agents", [".md"]], [".kiro/agents", [".md", ".json"]],
  [".junie/agents", [".md"]], [".factory/droids", [".md"]], [".qwen/agents", [".md"]], [".augment/agents", [".md"]],
  [".trae/agents", [".md"]], [".kilo/agents", [".md"]], [".cline/agents", [".md"]], [".devin/agents", [".md"]],
];

const RULE = [".md", ".mdc"];
const TOOL_FOLDERS: [folder: string, endings: string[]][] = [
  [".cursor/commands/", [".md"]], [".claude/commands/", [".md"]], [".devin/workflows/", [".md"]], [".github/prompts/", [".prompt.md"]],
  [".opencode/commands/", [".md"]], [".gemini/commands/", [".toml"]], [".kiro/prompts/", [".md"]], [".junie/commands/", [".md"]],
  [".augment/commands/", [".md"]], [".trae/commands/", [".md"]], [".kilo/commands/", [".md"]], [".clinerules/workflows/", [".md"]],
  [".roo/commands/", [".md"]], [".crush/commands/", [".md"]], [".firebender/commands/", [".mdc"]], [".factory/commands/", [".md"]],
  [".qwen/commands/", [".md"]], [".pi/prompts/", [".md"]],
  [".cursor/rules/", RULE], [".claude/rules/", RULE], [".github/instructions/", RULE], [".devin/rules/", RULE], [".windsurf/rules/", RULE],
  [".agents/rules/", RULE], [".trae/rules/", RULE], [".clinerules/", RULE], [".cline/rules/", RULE], [".roo/rules/", RULE],
  [".tabnine/guidelines/", RULE], [".augment/rules/", RULE], [".kilocode/rules/", RULE], [".junie/rules/", RULE], [".kiro/steering/", RULE],
  [".grok/rules/", RULE], [".firebender/rules/", RULE],
];

const TOOL_FILES = [
  ".cursor/rules/project.mdc", ".claude/CLAUDE.md", ".github/copilot-instructions.md", ".devin/rules/project.md",
  ".trae/rules/project_rules.md", ".clinerules/project.md", ".roo/rules/project.md", ".tabnine/guidelines/project.md",
  ".augment/rules/project.md", ".junie/AGENTS.md", ".junie/guidelines.md", ".kiro/steering/project.md",
  ".openhands/microagents/repo.md", ".firebender/rules/project.mdc", "AGENTS.md", "CLAUDE.md", ".windsurfrules", ".rules", ".clinerules",
  ".aider.conf.yml", ".goosehints", "WARP.md", "GEMINI.md", "CRUSH.md", "QWEN.md", ".cursorrules",
];

/** The path that 4.x showed to everyone, or null when it showed only the default name of the type. */
export function publicPathBefore(path: string | null): string | null {
  if (!path) return null;
  const p = path.replace(/\\/g, "/");
  const lower = `/${p.toLowerCase()}`;
  const mcp = MCP_FILES.find((f) => lower.endsWith(`/${f}`));
  if (mcp) return mcp;

  const slash = p.lastIndexOf("/");
  // 4.x cut one character off a path without a folder. Nothing in the lists can match that.
  const parent = p.slice(0, slash).toLowerCase();
  const file = p.slice(slash + 1);
  const ends = (endings: string[]) => endings.some((e) => file.toLowerCase().endsWith(e) && file.length > e.length);
  for (const [folder, endings] of AGENT_FOLDERS) {
    if (`/${parent}`.endsWith(`/${folder}`) && ends(endings)) return `${folder}/${file}`;
  }
  for (const [folder, endings] of TOOL_FOLDERS) {
    const at = lower.indexOf(`/${folder}`);
    if (at >= 0 && ends(endings)) return `${folder}${p.slice(at + folder.length)}`;
  }
  return TOOL_FILES.find((own) => (own.includes("/") ? lower.endsWith(`/${own.toLowerCase()}`) : file === own)) ?? null;
}

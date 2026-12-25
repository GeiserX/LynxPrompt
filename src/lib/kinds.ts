import type { Kind } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";

export type { Kind };
export const KINDS: Kind[] = ["skill", "instructions", "agent", "mcp"];
export const isKind = (value: unknown): value is Kind => KINDS.includes(value as Kind);

export const KIND: Record<Kind, { name: string; many: string; what: string }> = {
  skill: { name: "Skill", many: "Skills", what: "A folder with a SKILL.md, and any scripts and notes it needs." },
  instructions: { name: "Instructions", many: "Instructions", what: "One text file that an agent always reads, such as AGENTS.md or CLAUDE.md." },
  agent: { name: "Agent", many: "Agents", what: "One Markdown file that describes a helper with its own task." },
  mcp: { name: "MCP config", many: "MCP configs", what: "One JSON file that names the MCP servers of a project." },
};

const text = (path: string, content: string, executable = false): FileContent => ({ path, data: new TextEncoder().encode(content), executable });

/** A short example of each kind to start from. */
export const starter = (kind: Kind): FileContent[] => STARTERS[kind]();
const STARTERS: Record<Kind, () => FileContent[]> = {
  skill: () => [
    text(
      "SKILL.md",
      `---
name: release-notes
description: Writes release notes from the commits since the last tag. Use it when somebody asks for release notes or a changelog entry.
---

# Release notes

1. Run \`git describe --tags --abbrev=0\` to find the last tag.
2. Read the commits since then with \`git log <tag>..HEAD --oneline\`.
3. Group them as Added, Changed and Fixed. Leave out what users do not notice.
4. Write one plain sentence per change.
`
    ),
  ],
  instructions: () => [
    text(
      "AGENTS.md",
      `# Working in this repository

- Install with \`npm ci\`. Run \`npm test\` before every commit.
- Keep a change small, and add a test for every fix.
- Never commit a secret. Local settings belong in \`.env\`, which git ignores.
`
    ),
  ],
  agent: () => [
    text(
      "reviewer.md",
      `---
name: reviewer
description: Reviews a change for mistakes before it is merged.
---

Read the whole change first. Report only problems that you can explain with a file and a line.
Start with what breaks, then what is missing, then what is unclear.
`
    ),
  ],
  mcp: () => [text(".mcp.json", `${JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://docs.example.com/mcp" } } }, null, 2)}\n`)],
};

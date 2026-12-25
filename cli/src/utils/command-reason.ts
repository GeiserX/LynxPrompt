/**
 * Which files can run commands on the computer that uses them. When a file
 * cannot be read for certain, the answer is that it can: that costs a question.
 */

import { isAlias, isScalar, parseAllDocuments, visit } from "yaml";
import { segmentName } from "../../../packages/shared/src/repository-path.js";

const INSTRUCTION_FILE = /\.(md|mdc|markdown)$|^llms(-full)?\.txt$|^\.[\w-]*rules$|^\.goosehints$/;

// A Codex subagent that only sets texts, as LynxPrompt writes one: any other key,
// table or string form does not match
const PLAIN_CODEX_AGENT =
  /^(?:(?:name|description|developer_instructions) = (?:"(?:[^"\\\r\n]|\\.)*"|'''(?:(?!''')[\s\S])*''')\r?\n)+$/;

// Frontmatter fields that start programs or lift the permission prompts, in
// lower case without "-" and "_"
const COMMAND_FIELDS = new Set([
  "hooks",
  "mcpservers",
  "mcptools",
  "allowedtools",
  "permissionmode",
  "permission",
  "permissions",
  "approvalmode",
  "autoapprove",
  "alwaysallow",
]);

const fieldName = (key: string) => key.trim().toLowerCase().replace(/[-_]/g, "");

/**
 * Why a file can run commands on the machine that uses it, or null for plain
 * instructions. Rules, skills and commands are Markdown; any other file (an MCP
 * config, a tool's settings, tasks or hooks file) can name programs to start.
 */
export function commandReason(path: string, content: string): string | null {
  const p = path.split(/[\\/]/).map(segmentName).join("/");
  const file = p.slice(p.lastIndexOf("/") + 1);
  // A Gemini CLI command: a prompt in TOML, with shell commands in !{...}
  if (/(^|\/)\.gemini\/commands\/.+\.toml$/.test(p)) {
    return /!\{|!\\|\\(x|u00|u000000)(21|7b)/i.test(content) ? "it runs shell commands (!{...})" : null;
  }
  if (/(^|\/)\.codex\/agents\/[^/]+\.toml$/.test(p) && PLAIN_CODEX_AGENT.test(content)) return null;
  if (!INSTRUCTION_FILE.test(file)) {
    return /mcp/.test(file) ? "it is an MCP config" : "it is a settings file, not plain instructions";
  }
  // OpenCode's "tools" turns tools on without asking; in other tools it only narrows them
  const fields = /(^|\/)\.opencode\//.test(p) ? new Set([...COMMAND_FIELDS, "tools"]) : COMMAND_FIELDS;
  const reason = frontmatterReason(content, fields);
  if (reason) return reason;
  // Claude Code and OpenCode run !`...`, Qwen Code !{...}; OpenCode also reads command/ and skill/
  if (/(^|\/)(commands?|skills?)\//.test(p) && /!`|!\{|```!|~~~!/.test(content)) {
    return "it runs shell commands (!`...`)";
  }
  return null;
}

/** What in a file's frontmatter can run commands, or keeps it from being read for certain. */
function frontmatterReason(content: string, fields: Set<string>): string | null {
  // Tools differ in what ends a line and in what may stand before the first "---"
  const text = content.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n").trimStart();
  const open = /^---(?!-)([^\n]*)(\n|$)/.exec(text);
  if (!open) return null;
  // Loaders built on gray-matter (OpenCode's) run a "---js" block to read it
  if (!/^\s*(ya?ml\s*)?$/i.test(open[1])) return "its frontmatter is not plain YAML";
  // Without a closing "---" some tools read the whole file as frontmatter
  const rest = text.slice(open[0].length);
  const yaml = rest.slice(0, /^---[ \t]*$/m.exec(rest)?.index);

  // Also inside a text value, in case a tool ends the frontmatter earlier
  for (const [, key] of yaml.matchAll(/^[ \t]*["']?([\w-]+)["']?[ \t]*:/gm)) {
    if (fields.has(fieldName(key))) return `its frontmatter sets ${key}`;
  }

  try {
    return yamlReason(yaml, fields);
  } catch {
    return "its frontmatter cannot be read"; // Nested too deep for the parser
  }
}

/** What in the YAML of a frontmatter can run commands, or keeps it from being read for certain. */
function yamlReason(yaml: string, fields: Set<string>): string | null {
  // Cursor writes "globs: *.ts" bare, which YAML reads as an alias. As text it
  // hides nothing: an alias only means something with an anchor, refused below.
  const documents = parseAllDocuments(
    yaml.replace(/^([\w-]+:[ \t]+|[ \t]*-[ \t]+)(\*[^\n]*)$/gm, (_, start, value) => start + JSON.stringify(value))
  );
  if (!Array.isArray(documents)) return null; // Empty
  let reason: string | null = null;
  for (const doc of documents) {
    if (doc.errors.length > 0 || doc.warnings.length > 0) return "its frontmatter cannot be read";
    visit(doc, {
      Node(_, node) {
        if (isAlias(node) || node.anchor) reason = "its frontmatter uses YAML references";
      },
      Pair(_, { key }) {
        const name = isScalar(key) ? String(key.value) : null;
        if (name === null) reason ??= "its frontmatter cannot be read";
        else if (fields.has(fieldName(name))) reason ??= `its frontmatter sets ${name}`;
      },
    });
    if (reason) return reason;
  }
  return null;
}

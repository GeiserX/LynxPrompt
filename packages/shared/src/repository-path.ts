/**
 * The rules for a blueprint's repository path: where in a project its file may
 * be written, and which files can run commands. The server cleans paths with
 * them before it stores or returns one, and the CLI applies them again to every
 * path it reads from a server or from .lynxprompt/blueprints.yml.
 *
 * lynxprompt-action keeps a copy (src/utils/repositoryPath.ts); change both.
 */

// C0 and C1 controls, line separators, and the characters that reorder text
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/**
 * The path with "/" separators and "." and ".." segments resolved, or null when
 * it does not name a file a blueprint may be written to: an absolute path, a
 * drive letter, a ".." that leaves the repository, control characters, or a
 * protected path.
 */
export function cleanRepositoryPath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const path = input.trim().replace(/\\/g, "/");
  if (CONTROL_CHARACTERS.test(path) || path.startsWith("/") || /^[a-z]:/i.test(path)) return null;
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
    } else if (/^[. ]+$/.test(segment)) {
      return null; // Windows drops trailing dots and spaces, so ".. " is ".." there
    } else {
      segments.push(segment);
    }
  }
  if (segments.length === 0) return null;
  const clean = segments.join("/");
  return isProtectedPath(clean) ? null : clean;
}

/**
 * A path segment as the file system may read it: some ignore case, invisible
 * characters, trailing dots and spaces, or a ":stream" suffix.
 */
function segmentName(segment: string): string {
  return segment
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .split(":")[0]
    .replace(/[. ]+$/, "");
}

/** Whether a path is inside a .git folder or .github/workflows, at any depth. */
export function isProtectedPath(path: string): boolean {
  const names = path.split(/[\\/]/).map(segmentName);
  // "git~1" is the short name Windows gives ".git"
  return names.some(
    (name, i) =>
      /^(\.git|git~\d+)$/.test(name) ||
      (/^(\.github|github~\d+)$/.test(name) && /^(workflows|workfl~\d+)$/.test(names[i + 1] ?? ""))
  );
}

const INSTRUCTION_FILE = /\.(md|mdc|markdown|txt)$|^\.[\w-]*rules$|^\.goosehints$/;

/**
 * Why a file can run commands on the machine that uses it, or null for plain
 * instructions. Rules, skills and commands are Markdown; any other file (an MCP
 * config, a tool's settings, tasks or hooks file) can name programs to start.
 */
export function commandReason(path: string, content: string): string | null {
  const p = path.replace(/\\/g, "/").toLowerCase();
  const file = p.slice(p.lastIndexOf("/") + 1);
  // A Gemini CLI command: a prompt in TOML, with shell commands in !{...}
  if (/(^|\/)\.gemini\/commands\/.+\.toml$/.test(p)) {
    return /!\{|!\\|\\(x|u00|u000000)(21|7b)/i.test(content) ? "it runs shell commands (!{...})" : null;
  }
  if (!INSTRUCTION_FILE.test(file)) {
    return /mcp/.test(file) ? "it is an MCP config" : "it is a settings file, not plain instructions";
  }
  const field = commandField(content);
  if (field) return `its frontmatter sets ${field}`;
  if (/(^|\/)(commands|skills)\//.test(p) && /(^|\s)!`[^`]|^[ \t]*```+!/m.test(content)) {
    return "it runs shell commands (!`...`)";
  }
  return null;
}

/**
 * The frontmatter field that starts programs or lifts the permission prompts, if
 * any. Looks for the name in any YAML spelling instead of parsing: a field that
 * only looks like one costs a question, a missed one runs.
 */
function commandField(content: string): string | null {
  const frontmatter = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(content)?.[1];
  if (!frontmatter) return null;
  const named = /\b(hooks|mcpServers|mcp-servers|permissionMode)\b["']?\s*:/.exec(frontmatter);
  if (named) return named[1];
  // Keys YAML lets a file write without showing the name: "\x68ooks", "? key", aliases
  const encoded = frontmatter.split("\n").some((line) => {
    if (/^[ \t]*(\?\s|\*[^\s:]+\s+:)/.test(line)) return true;
    const quoted = line.search(/"[^"\\]*\\/);
    if (quoted < 0 || !line.includes(":", quoted)) return false;
    const before = line.slice(0, quoted);
    return !/:\s/.test(before) || before.includes("{");
  });
  return encoded ? "a field with an encoded name" : null;
}

/**
 * The rules for a blueprint's repository path: where in a project its file may
 * be written. The server cleans paths with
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
  // Again, now that the segments in front of a drive letter are gone ("a/../C:/x")
  if (/^[a-z]:/i.test(clean)) return null;
  return isProtectedPath(clean) ? null : clean;
}

/**
 * A path segment as the file system may read it: some ignore case, invisible
 * characters, trailing dots and spaces, or a ":stream" suffix.
 */
export function segmentName(segment: string): string {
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

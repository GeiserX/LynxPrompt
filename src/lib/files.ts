import { mayInstall } from "../../packages/core/src/install";
import { asText, frontmatter, kindRule, type Kind } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { byBytes, isJunk, pathRule, setProblems, type FileContent } from "../../packages/core/src/paths";
import { count } from "./format";
import { pathText, ruleText } from "./problems";

// Files between a drop, the editor and an upload. Everything here runs in the
// browser and is checked by the server again.

/** One item that a drop would save. */
export type Found = { kind: Kind; name: string; description: string; files: FileContent[]; repositoryPath?: string };

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
/** The folders of a path, the outermost first. */
function foldersOf(path: string): string[] {
  const out: string[] = [];
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) out.push(path.slice(0, at));
  return out;
}
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const isMarkdown = (path: string) => /\.(md|mdc|markdown)$/i.test(path);
export const sorted = (files: FileContent[]) => [...files].sort((a, b) => byBytes(a.path, b.path));

/** The first characters, counted like the limits. */
const cut = (text: string, limit: number) => [...text.toWellFormed().replaceAll("\0", "")].slice(0, limit).join("");

/** What the frontmatter of a Markdown file says about itself. */
export function headOf(file: FileContent | undefined): { name?: string; description?: string } {
  const head = file && frontmatter(asText(file.data) ?? "");
  if (typeof head !== "object" || head === null) return {};
  const { name, description } = head as Record<string, unknown>;
  return { ...(typeof name === "string" ? { name } : {}), ...(typeof description === "string" ? { description } : {}) };
}

/** The name and description that an item gets from its files. A skill has them in SKILL.md. */
export function textsOf(kind: Kind, files: FileContent[]): { name: string; description: string } {
  const main = mainFile(kind, files);
  const head = main?.path.endsWith(".md") ? headOf(main) : {};
  const name = kind === "skill" ? (head.name ?? "") : (main?.path ?? "");
  return { name: cut(name.trim(), LIMITS.nameCharacters), description: cut((head.description ?? "").trim(), LIMITS.descriptionCharacters) };
}
export const mainFile = <T extends { path: string }>(kind: Kind, files: T[]): T | undefined =>
  (kind === "skill" ? files.find((f) => f.path === "SKILL.md") : undefined) ?? files[0];

const KINDS_BY_PLACE: Kind[] = ["mcp", "agent", "instructions"];
/** The kind of one file by the place where an agent reads it. */
const kindAt = (path: string) => KINDS_BY_PLACE.find((kind) => mayInstall("project", kind, path));

/** The kind of a file that was dropped alone. */
function kindAlone(file: FileContent): Kind {
  if (file.path === "SKILL.md") return "skill";
  const known = kindAt(file.path);
  if (known) return known;
  if (!kindRule("mcp", [file])) return "mcp";
  const head = file.path.endsWith(".md") ? headOf(file) : {};
  return head.name && head.description ? "agent" : "instructions";
}

const found = (kind: Kind, files: FileContent[], repositoryPath?: string): Found => ({
  kind, files: sorted(files), ...textsOf(kind, files), ...(repositoryPath && !pathRule(repositoryPath) ? { repositoryPath } : {}),
});

/**
 * Sorts dropped files into items: each folder with a SKILL.md is a skill, and
 * a file in a place that agents read is an item of its own. Junk and the rest
 * are named, so nothing goes away unseen.
 */
export function sortFiles(dropped: FileContent[]): { items: Found[]; junk: string[]; rest: string[] } {
  // macOS gives names in another Unicode form
  const all = dropped.map((f) => ({ ...f, path: f.path.normalize("NFC") }));
  const junk = all.filter((f) => isJunk(f.path)).map((f) => f.path).sort(byBytes);
  const files = sorted(all.filter((f) => !isJunk(f.path)));
  if (files.length === 1 && !files[0].path.includes("/")) return { items: [found(kindAlone(files[0]), files)], junk, rest: [] };

  const roots = new Set(files.filter((f) => nameOf(f.path) === "SKILL.md").map((f) => folderOf(f.path)));
  // Each file once: the outermost folder with a SKILL.md that it lies in
  const skills = new Map<string, FileContent[]>();
  const taken = new Set<FileContent>();
  for (const file of files) {
    const root = roots.has("") ? "" : foldersOf(file.path).find((folder) => roots.has(folder));
    if (root === undefined) continue;
    taken.add(file);
    const inside = { ...file, path: root === "" ? file.path : file.path.slice(root.length + 1) };
    const others = skills.get(root);
    if (others) others.push(inside);
    else skills.set(root, [inside]);
  }
  const items = [...skills.values()].map((inside) => found("skill", inside));
  const top = /^[^/]+\//.exec(files[0]?.path ?? "")?.[0];
  // The dropped folder is the repository, or a folder of it such as `.claude`
  const common = top && !top.startsWith(".") && files.every((f) => f.path.startsWith(top)) ? top.length : 0;
  const rest: string[] = [];
  for (const file of files.filter((f) => !taken.has(f))) {
    const place = file.path.slice(common);
    const kind = kindAt(place);
    if (kind) items.push(found(kind, [{ ...file, path: nameOf(place) }], folderOf(place)));
    else rest.push(file.path);
  }
  // One folder around one file that no agent has a place for
  if (!items.length && files.length === 1) {
    const only = { ...files[0], path: nameOf(files[0].path) };
    return { items: [found(kindAlone(only), [only])], junk, rest: [] };
  }
  return { items, junk, rest };
}

export type Problem = { path?: string; text: string };

/** What is found out about files once, as long as the list stays the same one. Nobody changes a list of files in place. */
export function once<T>(work: (kind: Kind, files: FileContent[]) => T): (kind: Kind, files: FileContent[]) => T {
  const known = new WeakMap<FileContent[], Map<Kind, T>>();
  return (kind, files) => {
    const kinds = known.get(files) ?? new Map<Kind, T>();
    known.set(files, kinds);
    if (!kinds.has(kind)) kinds.set(kind, work(kind, files));
    return kinds.get(kind)!;
  };
}

/** Why the server would not take these files as a version, in the order in which a person can mend them. */
export const problemsOf = once((kind, files): Problem[] => {
  const out: Problem[] = [];
  for (const { path } of files) {
    const rule = isJunk(path) ? "junk" : pathRule(path);
    if (rule) out.push({ path, text: pathText(rule) });
  }
  for (const { path, rule } of setProblems(files.map((f) => f.path))) out.push({ path, text: pathText(rule) });
  const size = files.reduce((sum, f) => sum + f.data.length, 0);
  if (files.length > LIMITS.filesPerVersion) out.push({ text: `These are ${files.length} files. One item takes ${LIMITS.filesPerVersion}.` });
  if (size > LIMITS.unpackedBytesPerVersion) out.push({ text: `The files have ${count(size, "byte")} together. One item takes ${count(LIMITS.unpackedBytesPerVersion, "byte")}, so ${count(size - LIMITS.unpackedBytesPerVersion, "byte")} must go.` });
  const rule = kindRule(kind, files);
  if (rule) out.push({ text: ruleText(rule) });
  return out;
});

// ---- edits

export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
export const sameFile = (a: FileContent | undefined, b: FileContent | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.executable === b.executable && sameBytes(a.data, b.data));

export const byPath = (files: FileContent[]) => new Map(files.map((f) => [f.path, f]));

/** What an edit sends: only the files that differ from the base, and the names of those that go. */
export function editOf(base: FileContent[], now: FileContent[]): { changed: FileContent[]; deleted: string[] } {
  const [old, next] = [byPath(base), byPath(now)];
  return { changed: now.filter((f) => !sameFile(old.get(f.path), f)), deleted: base.filter((f) => !next.has(f.path)).map((f) => f.path) };
}

/** One file that both sides changed. An absent file is `undefined`. Each side has its own path when somebody renamed it. */
export type Clash = { path: string; mine?: FileContent; theirs?: FileContent };
export type Joined = {
  files: FileContent[];
  clashes: Clash[];
  /** Paths that were taken without a question, because only one side changed them. */
  onlyMine: string[];
  onlyTheirs: string[];
};

/** Joins two edits of one base, file by file. Nobody has the base any more when it is null: then every difference is a choice. */
export function join(kind: Kind, base: FileContent[] | null, mine: FileContent[], theirs: FileContent[]): Joined {
  const none = { clashes: [], onlyMine: [], onlyTheirs: [] };
  // A kind with one file is one choice, its name included: two files would be no item
  if (kind !== "skill") {
    if (sameSet(mine, theirs) || (base && sameSet(mine, base))) return { ...none, files: theirs };
    if (base && sameSet(theirs, base)) return { ...none, files: mine };
    if (mine.length === 1 && theirs.length === 1) return { ...none, files: [], clashes: [{ path: theirs[0].path, mine: mine[0], theirs: theirs[0] }] };
  }
  const [b, m, t] = [byPath(base ?? []), byPath(mine), byPath(theirs)];
  const out: Joined = { files: [], clashes: [], onlyMine: [], onlyTheirs: [] };
  for (const path of new Set([...b.keys(), ...m.keys(), ...t.keys()])) {
    const [old, my, their] = [b.get(path), m.get(path), t.get(path)];
    if (sameFile(my, their)) { if (their) out.files.push(their); }
    else if (base && sameFile(my, old)) { out.onlyTheirs.push(path); if (their) out.files.push(their); }
    else if (base && sameFile(their, old)) { out.onlyMine.push(path); if (my) out.files.push(my); }
    else out.clashes.push({ path, mine: my, theirs: their });
  }
  out.clashes.sort((x, y) => byBytes(x.path, y.path));
  return { ...out, files: sorted(out.files), onlyMine: out.onlyMine.sort(byBytes), onlyTheirs: out.onlyTheirs.sort(byBytes) };
}
export const sameSet = (a: FileContent[], b: FileContent[]) => { const { changed, deleted } = editOf(a, b); return !changed.length && !deleted.length; };

// ---- from one kind to another

/** The text without its frontmatter. */
function bodyOf(text: string): string {
  const end = /^---\n[^]*?\n---\n/.exec(text);
  return end ? text.slice(end[0].length) : text;
}

/** A command or an instruction file as a skill of its own: the same text below a name and a description. */
export function asSkill(path: string, original: string): FileContent[] {
  // One kind of line end: the head that is written here has it too
  const text = original.replace(/\r\n?/g, "\n");
  const head = headOf({ path, data: new TextEncoder().encode(text), executable: false });
  const slug = nameOf(path).replace(/(\.\w+)+$/, "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
  const body = bodyOf(text).trimStart();
  const first = body.split("\n").find((line) => line.trim())?.replace(/^[#>*\-\s]+/, "").trim();
  const description = cut(head.description || first || "Say here when an agent should use this skill.", LIMITS.descriptionCharacters);
  const skill = `---\nname: ${slug || "my-skill"}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
  return [{ path: "SKILL.md", data: new TextEncoder().encode(skill), executable: false }];
}

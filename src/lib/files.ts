import kinds from "../../spec/kinds.json";
import { mayInstall } from "../../packages/core/src/install";
import { asText, formOf, headOf, kindRule, readFrontmatter, type Kind } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { byBytes, isJunk, pathRule, setProblems, type FileContent } from "../../packages/core/src/paths";
import { count, number } from "./format";
import { visible } from "./hidden";
import { pathText, ruleText } from "./problems";

// Files between a drop, the editor and an upload. Everything here runs in the
// browser and is checked by the server again.

/** One item that a drop would save. */
export type Found = { kind: Kind; name: string; description: string; files: FileContent[]; repositoryPath?: string; /** The dropped folder of a skill. */ from?: string };
/** The names of what a drop held and no item has: what a system or a tool made, and the rest. `zipped` are those of the rest that came in a zip. */
export type Left = { junk: string[]; rest: string[]; zipped?: string[] };
export const NOTHING_LEFT: Left = { junk: [], rest: [] };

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
 * a file in a place that agents read is an item of its own. So is each one of
 * `chosen`, wherever it belongs: the person took it by itself, and a text gets the
 * same answer alone and next to others. One that is no text stops no other item. Junk and the rest are named, so nothing
 * goes away unseen.
 */
export function sortFiles(dropped: FileContent[], chosen: string[] = []): { items: Found[]; junk: string[]; rest: string[] } {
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
  const items = [...skills].map(([root, inside]): Found => ({ ...found("skill", inside), ...(root && { from: root }) }));
  const top = /^[^/]+\//.exec(files[0]?.path ?? "")?.[0];
  // The dropped folder is the repository, or a folder of it such as `.claude`
  const common = top && !top.startsWith(".") && files.every((f) => f.path.startsWith(top)) ? top.length : 0;
  const rest: string[] = [];
  const own = new Set(chosen.map((path) => path.normalize("NFC")));
  for (const file of files.filter((f) => !taken.has(f))) {
    const place = file.path.slice(common);
    const kind = kindAt(place);
    if (own.has(file.path) && asText(file.data) !== null) items.push(found(kindAlone(file), [file]));
    else if (kind) items.push(found(kind, [{ ...file, path: nameOf(place) }], folderOf(place)));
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

/** How far the block at the start of a SKILL.md can be read. */
export function blockOf(text: string): "none" | "no end" | "unreadable" | "read" {
  if (readFrontmatter(text)) return "read";
  const [first, ...rest] = text.split(/\r?\n/);
  if (first !== "---") return "none";
  return rest.includes("---") ? "unreadable" : "no end";
}

const NAME = new RegExp(kinds.skillName);
/** What is wrong in the block at the start of this SKILL.md, or that there is none. */
function headProblems(files: FileContent[]): string[] {
  const text = asText(files.find((f) => f.path === "SKILL.md")!.data);
  if (text === null) return ["SKILL.md is not UTF-8 text. Save it as UTF-8, then add it again."];
  const block = blockOf(text);
  // What a name or a description cannot be is said when one breaks it
  if (block === "none") return ["SKILL.md has to start with a block between two lines of ---, with a name and a description."];
  if (block === "no end") return ["The block at the start of SKILL.md has no end. Put a line with only --- after the description."];
  if (block === "unreadable") return ["The block between the two lines of --- in SKILL.md cannot be read. A text with a colon and a space in it needs quotes around it, a quote that opens has to close, and no name can stand there twice."];
  // Without any field it is empty, or no list of fields at all
  const { name, description } = (readFrontmatter(text)!.value ?? {}) as { name?: unknown; description?: unknown };
  const out: string[] = [];
  for (const [what, value] of [["name", name], ["description", description]] as const) {
    if (value === undefined || value === null || value === "") out.push(`The block at the start of SKILL.md has no ${what}.`);
    else if (typeof value !== "string") out.push(`The ${what} in SKILL.md is not text. Put it between quotes.`);
  }
  if (typeof name === "string" && name) {
    const wrong = [...new Set(name.normalize("NFC").replace(/[a-z0-9-]/g, ""))].map((c) => (c === " " ? "a space" : visible(c)));
    if (wrong.length) out.push(`The name in SKILL.md cannot have ${wrong.slice(0, 10).join(", ")}${wrong.length > 10 ? " and others" : ""}. It can have small letters from a to z, digits and single hyphens.`);
    else if (!NAME.test(name)) out.push("The name in SKILL.md can have a single hyphen between letters or digits, and none at its start or end.");
    if (name.length > kinds.skillNameCharacters) out.push(`The name in SKILL.md has ${number(name.length)} characters. It can have at most ${kinds.skillNameCharacters}.`);
  }
  const length = typeof description === "string" ? [...description].length : 0;
  if (length > LIMITS.descriptionCharacters) out.push(`The description in SKILL.md has ${number(length)} characters. It can have at most ${number(LIMITS.descriptionCharacters)}.`);
  return out;
}
/** A skill that only a change of the text in its SKILL.md can mend. Nobody can see a byte order mark there, so that one is for the editor of the person. */
export function isTextToMend(kind: Kind, files: FileContent[]): boolean {
  if (kindRule(kind, files) !== "skill_frontmatter_invalid") return false;
  const { data } = files.find((f) => f.path === "SKILL.md")!;
  return asText(data) !== null && formOf(data) !== "mark";
}

/** What the files break in the rule of their kind. */
function kindProblems(kind: Kind, files: FileContent[]): string[] {
  const rule = kindRule(kind, files);
  if (!rule) return [];
  if (["skill_frontmatter_invalid", "not_text", "not_mcp_json"].includes(rule)) {
    const main = mainFile(kind, files)!;
    const [name, form] = [visible(main.path), formOf(main.data)];
    if (form === "utf16") return [`${name} is saved as UTF-16. Save it as UTF-8, then add it again.`];
    if (form === "mark") {
      // All of them at once: a file can start with thousands
      let start = 0;
      while (formOf(main.data.subarray(start)) === "mark") start += 3;
      const rest = files.map((f) => (f === main ? { ...f, data: f.data.subarray(start) } : f));
      return [`${name} starts with a byte order mark (BOM), which nobody sees. Save it as UTF-8 without BOM, then add it again.`, ...kindProblems(kind, rest)];
    }
  }
  return rule === "skill_frontmatter_invalid" ? headProblems(files) : [ruleText(rule)];
}

/** Why the server would not take these files as a version, in the order in which a person can mend them. */
export const problemsOf = once((kind, files): Problem[] => {
  const out: Problem[] = [];
  for (const { path } of files) {
    const rule = isJunk(path) ? "junk" : pathRule(path);
    if (rule) out.push({ path, text: pathText(rule, path) });
  }
  for (const { path, rule } of setProblems(files.map((f) => f.path))) out.push({ path, text: pathText(rule) });
  const size = files.reduce((sum, f) => sum + f.data.length, 0);
  if (files.length > LIMITS.filesPerVersion) out.push({ text: `There are ${files.length} files. An item can have at most ${LIMITS.filesPerVersion}.` });
  if (size > LIMITS.unpackedBytesPerVersion) out.push({ text: `The files are ${count(size, "byte")} in total. An item can have at most ${count(LIMITS.unpackedBytesPerVersion, "byte")}. Remove at least ${count(size - LIMITS.unpackedBytesPerVersion, "byte")}.` });
  out.push(...kindProblems(kind, files).map((text) => ({ text })));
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

const slugOf = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");

/** A command or an instruction file as a skill of its own: the same text below a name and a description. `name` is the one in the library. */
export function asSkill(path: string, original: string, name = nameOf(path)): FileContent[] {
  // One kind of line end: the head that is written here has it too
  const text = original.replace(/\r\n?/g, "\n");
  const head = headOf({ path, data: new TextEncoder().encode(text), executable: false });
  // A name that the person gave says more than the one of the file
  const slug = (name === nameOf(path) ? "" : slugOf(name)) || slugOf(nameOf(path).replace(/(\.\w+)+$/, ""));
  const body = bodyOf(text).trimStart();
  const first = body.split("\n").find((line) => line.trim())?.replace(/^[#>*\-\s]+/, "").trim();
  const description = cut(head.description || first || "Say here when an agent should use this skill.", LIMITS.descriptionCharacters);
  const skill = `---\nname: ${JSON.stringify(slug || "my-skill")}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
  return [{ path: "SKILL.md", data: new TextEncoder().encode(skill), executable: false }];
}

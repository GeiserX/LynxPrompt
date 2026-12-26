import { isJunk, pathKey, pathRule, readManifest, setProblems, type FileContent, type FileEntry, type Kind } from "../../core/src";
import { isId, isKind } from "./api";
import { sha256 } from "./files";
import { Problem } from "./problem";
import { commandText, line } from "./text";

// `.lynxprompt/items.json`, and what differs between it, the disk and the
// server. The file can come with a repository, so nothing in it is trusted.

export const TRACKING = ".lynxprompt/items.json";

/** `local`: the digest of the file as it was written here, when that is not the file of the server. */
export type Tracked = FileEntry & { local?: string };
export type Entry = {
  id: string; kind: Kind; version: number; collectionId: string; updatedAt: string;
  /** A folder for a skill, a whole file path for the other kinds. */
  targets: string[];
  files: Tracked[];
  /** Places that may hold values which were filled in. Also ones that are no target any more. */
  filled?: string[];
  unconfirmed?: true;
};

const KEYS = "collectionId,files,filled,id,kind,targets,unconfirmed,updatedAt,version".split(",");
const isPlace = (v: unknown): v is string => typeof v === "string" && pathRule(v.replace(/^(~|%APPDATA%)\//, "")) === null && !isJunk(v);
const arePlaces = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isPlace) && new Set(v).size === v.length;

function readEntry(v: any): Entry {
  const { id, kind, version, collectionId, updatedAt, targets, files, filled, unconfirmed } = v;
  const digest = (d: unknown) => d === undefined || (typeof d === "string" && /^[0-9a-f]{64}$/.test(d));
  if (
    !Object.keys(v).every((key) => KEYS.includes(key)) || !isId(id) || !isKind(kind) || !Number.isSafeInteger(version) || version < 1 || !isId(collectionId) ||
    typeof updatedAt !== "string" || !arePlaces(targets) || (filled !== undefined && !arePlaces(filled)) ||
    !Array.isArray(files) || !files.every((f) => digest(f.local)) || ![undefined, true].includes(unconfirmed)
  ) throw new Error();
  const { files: plain } = readManifest(JSON.stringify({ format: 1, files: files.map(({ local: _, ...file }) => file) }));
  if (kind !== "skill" && plain.length !== 1) throw new Error();
  return {
    id, kind, version, collectionId, updatedAt, targets, files: plain.map((f) => withLocal(f, files.find((x) => x.path === f.path).local)),
    ...(filled && { filled }), ...(unconfirmed && { unconfirmed }),
  };
}
export const withLocal = ({ path, size, sha256: digest, executable }: FileEntry, local: string | undefined): Tracked =>
  ({ path, size, sha256: digest, executable, ...(local !== undefined && local !== digest && { local }) });

/** The entries of a tracking file. Anything that is not understood stops the command: it is never treated as empty. */
export function readTracking(text: string, server: string | null, where = TRACKING): { server: string; items: Entry[] } {
  let value: any;
  const stop = (why: string) => new Problem("tracking", line`${where} ${why} Nothing was changed.`);
  try {
    value = JSON.parse(text);
  } catch {
    throw stop(/^(<{7}|={7}|>{7})/m.test(text) ? "holds a merge conflict of git. Resolve it first." : "is not JSON. Repair it, or restore it from git.");
  }
  if (typeof value !== "object" || value === null || value.format !== 2) throw stop("has a format that this version does not know. Install the newest version of this client.");
  if (typeof value.server !== "string") throw stop("names no server. Repair it, or restore it from git.");
  if (server !== null && value.server !== server) throw stop(`belongs to the server ${value.server}, but this command uses ${server}. A folder works with one server. Choose the right one with ${commandText("login", { server: value.server })} or LYNXPROMPT_API_URL, or use another folder. To update what you installed from an address, ${commandText("pull", { what: ["<address>"] })} needs neither.`);
  let items: Entry[];
  try {
    if (Object.keys(value).sort().join() !== "format,items,server") throw new Error();
    items = value.items.map(readEntry);
    if (new Set(items.map((e) => e.id)).size !== items.length) throw new Error();
  } catch {
    throw stop("holds an entry that this version does not understand. Repair it, or restore it from git.");
  }
  const clash = clashes(items.map((e) => ({ id: e.id, paths: pathsOf(e, e.files) })));
  if (clash.ids.length) throw stop(`links ${clash.ids.join(" and ")} to one place (${clash.paths.join(", ")}). Repair it, or restore it from git.`);
  return { server: value.server, items };
}
export const trackingText = (server: string, items: Entry[]): string => `${JSON.stringify({ format: 2, server, items }, null, 2)}\n`;

/** Where the files of an item lie for one target. */
export const placeOf = (kind: Kind, target: string, file: string): string => (kind === "skill" ? `${target}/${file}` : target);
export const pathsOf = ({ kind, targets }: Pick<Entry, "kind" | "targets">, files: { path: string }[]): string[] =>
  targets.flatMap((target) => files.map((f) => placeOf(kind, target, f.path)));

/** The items of one command that would share a file, or need a folder where another one has a file. */
export function clashes(items: { id: string; paths: string[] }[]): { ids: string[]; paths: string[] } {
  const bad = new Set(setProblems(items.flatMap((i) => i.paths)).map((p) => p.path));
  return { ids: items.filter((i) => i.paths.some((p) => bad.has(p))).map((i) => i.id), paths: [...bad] };
}

// ---- compare

/** `path` is the name that the disk has. `also` holds the names that open the same file, on a disk where capitals make no difference. */
export type Seen = { path: string; sha256: string; executable?: boolean; also?: string[] };
/** Windows has no execute bit, so there it is no difference. */
export const hasExecuteBit = process.platform !== "win32";
const asWritten = (f: { sha256: string; local?: string }) => f.local ?? f.sha256;
const equalFile = (a: { sha256: string; local?: string; executable?: boolean }, b: { sha256: string; local?: string; executable?: boolean }, bits = hasExecuteBit): boolean =>
  asWritten(a) === asWritten(b) && (!bits || (a.executable ?? false) === (b.executable ?? false));
export const seen = (files: FileContent[]): Seen[] => files.map(({ path, data, executable }) => ({ path, sha256: sha256(data), executable }));

export type FileState = { path: string; state: "unchanged" | "changed" | "missing" | "new" };
/** One copy on disk against the version that this machine has. `new` is a file that the version does not have. */
export function compare(tracked: Tracked[], disk: Seen[], bits = hasExecuteBit): FileState[] {
  const there = new Map(disk.map((f) => [f.path, f]));
  const known = new Set(tracked.map((f) => f.path));
  return [
    ...tracked.map(({ path, ...file }): FileState => {
      const now = there.get(path);
      return { path, state: !now ? "missing" : equalFile(file, now, bits) ? "unchanged" : "changed" };
    }),
    ...disk.filter((f) => !known.has(f.path)).map(({ path }): FileState => ({ path, state: "new" })),
  ];
}

export type Local = "unchanged" | "changed" | "missing" | "copies differ";
/** The `local` of the states in tracking.json. Files that the link does not track do not count here: a pull leaves them alone. */
export function localState(copies: FileState[][], sameCopies: boolean): Local {
  if (!sameCopies) return "copies differ";
  const states = copies[0].filter((f) => f.state !== "new").map((f) => f.state);
  return states.every((s) => s === "missing") ? "missing" : states.every((s) => s === "unchanged") ? "unchanged" : "changed";
}
export type Server = "same" | "newer" | "older" | "gone";
/** What the server has against a link. `older` is a server that went back, or a tracking file that someone changed. */
export const serverState = (entry: { version: number }, at: { version: number } | null): Server =>
  !at ? "gone" : at.version === entry.version ? "same" : at.version > entry.version ? "newer" : "older";
/** What pull and push do, as `v5.states` of tracking.json says. */
export function decide(command: "pull" | "push", local: Local, server: Server, named: boolean): "nothing" | "say changed" | "write" | "write named" | "write all" | "save" | "save named" | "refuse" | "refuse missing" | "refuse copies" | "say gone" | "refuse gone" | "refuse older" {
  if (server === "gone") return command === "pull" ? "say gone" : "refuse gone";
  if (server === "older") return "refuse older";
  if (local === "copies differ") {
    if (!named) return "refuse copies";
    if (command === "pull") return server === "same" ? "write named" : "write all";
    return server === "same" ? "save named" : "refuse";
  }
  if (command === "pull") {
    if (local === "unchanged") return server === "same" ? "nothing" : "write";
    if (local === "missing") return "write";
    return server === "same" ? "say changed" : "refuse";
  }
  if (local === "unchanged") return "nothing";
  if (local === "missing") return "refuse missing";
  return server === "same" ? "save" : "refuse";
}

/** What happens to single files when `next` takes the place of `tracked`, as `v5.updates` of tracking.json says. */
export function planUpdate(tracked: Tracked[], disk: Seen[], next: Tracked[], bits = hasExecuteBit): { write: string[]; remove: string[]; refuse: string[] } {
  const now = new Map([...disk.flatMap((f) => (f.also ?? []).map((name) => [name, f] as const)), ...disk.map((f) => [f.path, f] as const)]);
  const base = new Map(tracked.map((f) => [f.path, f]));
  const plan = { write: [] as string[], remove: [] as string[], refuse: [] as string[] };
  const taken = new Set<Seen>();
  for (const file of next) {
    const at = now.get(file.path);
    if (at) taken.add(at);
    // A file that only gets other capitals has its base under the old name, also when the disk has the new one already
    const before = base.get(file.path) ?? [at?.path, ...(at?.also ?? [])].map((name) => base.get(name ?? "")).find(Boolean);
    if (at && equalFile(file, at, bits)) {
      if (at.path !== file.path && !base.has(file.path)) plan.write.push(file.path);
      continue;
    }
    if (!at || (before && equalFile(before, at, bits))) plan.write.push(file.path);
    else plan.refuse.push(file.path);
  }
  const wanted = new Set(next.map((f) => f.path));
  for (const file of tracked) {
    const at = now.get(file.path);
    if (wanted.has(file.path) || !at || taken.has(at)) continue;
    (equalFile(file, at, bits) ? plan.remove : plan.refuse).push(file.path);
  }
  return plan;
}

/** A file or folder with more than one spelling, by its path on each side. Null where a side does not have it. */
export type Spelled = { linked: string | null; server: string | null; here: string[] };
/** The names that `--keep` refuses: ones that differ in capitals only, in the link, on the server or here. A folder that differs is named once, without what is in it. */
export function spellings(linked: string[], server: string[], here: string[]): Spelled[] {
  const places = new Map<string, { names: Set<string>; sides: Set<string>[] }>();
  for (const [side, paths] of [linked, server, here].entries()) for (const path of paths) {
    const [parts, keys] = [path.split("/"), pathKey(path).split("/")];
    parts.forEach((name, i) => {
      const key = keys.slice(0, i + 1).join("/");
      if (!places.has(key)) places.set(key, { names: new Set(), sides: [new Set(), new Set(), new Set()] });
      const place = places.get(key)!;
      place.names.add(name);
      place.sides[side].add(parts.slice(0, i + 1).join("/"));
    });
  }
  const only = (side: Set<string>) => [...side][0] ?? null;
  return [...places.values()].filter((p) => p.names.size > 1).map(({ sides }) => ({ linked: only(sides[0]), server: only(sides[1]), here: [...sides[2]] }));
}

// ---- consent

export type Change = "first" | "none" | "newer";
export const changeOf = (agreed: number | null, version: number): Change => (agreed === null ? "first" : agreed === version ? "none" : "newer");
/** Whether files of someone else need a yes, as `consent` of client.json says. Without a terminal nobody answers, and that is its `refuse`. */
export function consentFor(c: { mine: boolean; kind: Kind; group: string; change: Change; exact: boolean }): "go" | "ask" {
  return c.mine || c.change === "none" || (c.kind === "instructions" && c.group === "instructions") || c.exact ? "go" : "ask";
}

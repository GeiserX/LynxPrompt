import { pathKey, type FileContent, type Kind } from "../../core/src";
import { beforeOf, leftBehind, type Removal, type Root, type Write } from "./files";
import { Problem } from "./problem";
import { line, listed, type Line } from "./text";
import { hasExecuteBit, placeOf, planUpdate, spellings, type Entry, type Seen, type Spelled, type Tracked } from "./tracking";

// The one way from files that should lie at a target to what is written and
// removed there. pull and push both ask with what stands in here, so nothing
// that a person has here goes without a word.

export type Plan = {
  writes: Write[]; removals: Removal[];
  /** Files with something in them that the link does not cover, and that a write replaces. */
  replaces: string[];
  /** Files that are there and get another execute bit. */
  bits: string[];
  /** Files as the link knows them that go. A name that only gets other capitals is none. */
  deletes: string[];
  /** Files that the person changed and that the new version does not have. They are never removed. */
  stays: string[];
  /** Files that stand where a folder has to be, or the other way round, and do not go. */
  inTheWay: string[];
};

/**
 * `base` is what the link says about this target, and nothing for a new one.
 * `next` are the entries of `files`, with the digest of each as it is written.
 * `exact`: names get the capitals of `next` too. Otherwise the ones that the person gave to a file of the link stay.
 */
export function planAt(root: Root, kind: Kind, target: string, base: Tracked[], files: FileContent[], next: Tracked[], exact = false): Plan {
  const placed = (list: Tracked[]) => list.map((f) => ({ ...f, path: placeOf(kind, target, f.path) }));
  const [before, after] = [placed(base), placed(next)];
  const [had, wanted] = [new Set(before.map((f) => f.path)), new Map(after.map((f, i) => [f.path, files[i]]))];
  const disk = new Map<string, Seen & { executable: boolean; also: string[] }>();
  const at = new Map<string, Seen & { executable: boolean }>();
  const obstacles = new Map<string, string[]>();
  const spelled = (place: string) => root.spelled(place, kind === "skill" ? place.split("/").length - target.split("/").length : 1);
  for (const place of new Set([...had, ...wanted.keys()])) {
    const { file, inTheWay } = root.look(place);
    if (inTheWay.length) obstacles.set(place, inTheWay);
    if (!file) continue;
    const name = spelled(place);
    if (!disk.has(name)) disk.set(name, { path: name, ...beforeOf(file)!, also: [] });
    disk.get(name)!.also.push(place);
    at.set(place, disk.get(name)!);
  }
  const { write, remove, refuse } = planUpdate(before, [...disk.values()], after);
  const seen = (place: string) => {
    const file = at.get(place);
    // A new file can go into a folder that is there with other capitals
    return { name: file?.path ?? spelled(place), before: file ? { sha256: file.sha256, executable: file.executable } : null };
  };

  const goes = refuse.filter((p) => !wanted.has(p));
  const changed = [...write, ...refuse.filter((p) => wanted.has(p))];
  if (exact) changed.push(...[...wanted.keys()].filter((p) => !changed.includes(p) && seen(p).name !== p));
  const writes = changed.map((place): Write => {
    const { name, before: was } = seen(place);
    const path = had.has(place) && !exact ? name : place;
    const { data, executable } = wanted.get(place)!;
    return { path, data, executable, before: was, ...(name !== path && { from: name }) };
  });
  const removals = remove.map((place): Removal => ({ path: seen(place).name, before: seen(place).before! }));
  const keys = new Set([...wanted.keys()].map(pathKey));
  const leaves = new Set(removals.map((r) => root.spelled(r.path)));
  return {
    writes, removals, replaces: refuse.filter((p) => wanted.has(p)).map((p) => seen(p).name),
    bits: writes.filter((w) => hasExecuteBit && w.before && w.before.executable !== w.executable).map((w) => w.from ?? w.path),
    deletes: remove.filter((p) => !keys.has(pathKey(p))).map((p) => seen(p).name), stays: goes.map((p) => seen(p).name),
    inTheWay: [...new Set(writes.flatMap((w) => obstacles.get(w.path) ?? []))].filter((p) => !leaves.has(root.spelled(p))),
  };
}

/** What `--keep` cannot sort out at the targets of an item: names that differ only in capitals. None when nothing at all is here. */
export function spelledAt(root: Root, kind: Kind, targets: string[], base: (target: string) => Tracked[], next: Tracked[]): Spelled[] {
  const found = targets.map((target) => {
    const here = root.entries(target).flatMap((real) => {
      const inside = kind === "skill" && root.isFolder(real) ? root.list(real) : { files: [], folders: [] };
      return [real, ...[...inside.folders, ...inside.files].map((path) => `${real}/${path}`)];
    });
    const place = (list: { path: string }[]) => list.map((f) => placeOf(kind, target, f.path));
    return { here, names: spellings(place(base(target)), place(next), here) };
  });
  return found.some((f) => f.here.length) ? found.flatMap((f) => f.names) : [];
}

/** A file that a pull with `--keep` leaves as it is here. `both`: the server has something else there than the link, so the next push replaces that. */
export type Kept = { path: string; isGone: boolean; both: boolean };

/**
 * What a pull with `--keep` takes from the server at one target: only what is
 * unchanged here, or new there. All else stays, also a file that is gone here.
 * From a server that went back to an older version it takes nothing: the files
 * here can be the only copy of what it lost. Every name has one spelling here,
 * because `spelledAt` found no other one.
 */
export function keepAt(root: Root, kind: Kind, target: string, base: Tracked[], files: FileContent[], next: Tracked[], isOlder: boolean) {
  const place = (f: { path: string }) => placeOf(kind, target, f.path);
  const byPlace = (list: Tracked[]) => new Map(list.map((f) => [place(f), f]));
  const [old, now] = [byPlace(base), byPlace(next)];
  const { writes, removals, replaces, stays } = planAt(root, kind, target, base, files, next);
  // A copy without any of its files is missing, and one new file would not make it whole
  const isMissing = base.length > 0 && base.every((f) => !root.look(place(f)).file);
  const takesNothing = isOlder || isMissing;
  const mine = new Set([
    ...replaces, ...stays, ...(takesNothing ? removals.map((r) => r.path) : []),
    ...writes.filter((w) => takesNothing || (w.before === null && old.has(w.path))).map((w) => w.path),
  ]);
  const isTaken = (f: { path: string }) => !mine.has(place(f));
  const added = kind === "skill" && root.isFolder(target) ? root.list(target).files.map((path) => `${target}/${path}`).filter((path) => !old.has(path) && !now.has(path)) : [];
  const kept = [...new Set([...mine, ...added])].map((path): Kept => {
    const [was, is] = [old.get(path), now.get(path)];
    return { path, isGone: !root.look(path).file, both: !isMissing && (was?.sha256 !== is?.sha256 || was?.executable !== is?.executable) };
  });
  return { base: base.filter(isTaken), files: files.filter(isTaken), next: next.filter(isTaken), kept, isMissing };
}

/** The files here that the current version would replace, and the changed ones that it does not have. No option of a pull takes the second kind away. */
export function lossesAt(root: Root, { kind, targets, files: base }: Pick<Entry, "kind" | "targets" | "files">, next: Tracked[]): { replaces: string[]; stays: string[] } {
  // Only the names count here, so nothing is downloaded for this
  const files = next.map((f) => ({ ...f, data: new Uint8Array() }));
  const plans = targets.map((target) => planAt(root, kind, target, base, files, next));
  return { replaces: plans.flatMap((p) => p.replaces), stays: plans.flatMap((p) => p.stays) };
}

/** The plans of one command. `keepThem` says how the person keeps a file that has to go. */
export class Changes {
  readonly writes: Write[] = [];
  readonly removals: Removal[] = [];
  constructor(private readonly root: Root) {}

  /** Refuses what no answer can allow. The rest is for the question of the caller. */
  add(kind: Kind, target: string, base: Tracked[], files: FileContent[], next: Tracked[], keepThem: Line, exact: boolean): Plan {
    const plan = planAt(this.root, kind, target, base, files, next, exact);
    if (plan.stays.length) throw new Problem("conflict", stayText(plan.stays, keepThem));
    if (plan.inTheWay.length) throw new Problem("conflict", line`${listed(plan.inTheWay)} ${plan.inTheWay.length === 1 ? "is" : "are"} in the way of the new version. Nothing was changed. Move ${plan.inTheWay.length === 1 ? "it" : "them"} away, and run the command again.${leftBehind(plan.inTheWay)}`);
    this.writes.push(...plan.writes);
    this.removals.push(...plan.removals);
    return plan;
  }
}
const stayText = (paths: string[], keepThem: Line): Line =>
  line`${listed(paths)}: changed here, and the new version no longer has ${paths.length === 1 ? "it" : "them"}. Nothing was changed. Delete ${paths.length === 1 ? "it" : "them"} yourself, or ${keepThem}.`;

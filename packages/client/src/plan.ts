import { pathKey, type FileContent, type Kind } from "../../core/src";
import { beforeOf, type Removal, type Root, type Write } from "./files";
import { Problem } from "./problem";
import { line, listed, type Line } from "./text";
import { placeOf, planUpdate, type Seen, type Tracked } from "./tracking";

// The one way from files that should lie at a target to what is written and
// removed there. pull and push both ask with what stands in here, so nothing
// that a person has here goes without a word.

export type Plan = {
  writes: Write[]; removals: Removal[];
  /** Files with something in them that the link does not cover, and that a write replaces. */
  replaces: string[];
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
 */
export function planAt(root: Root, kind: Kind, target: string, base: Tracked[], files: FileContent[], next: Tracked[]): Plan {
  const placed = (list: Tracked[]) => list.map((f) => ({ ...f, path: placeOf(kind, target, f.path) }));
  const [before, after] = [placed(base), placed(next)];
  const [had, wanted] = [new Set(before.map((f) => f.path)), new Map(after.map((f, i) => [f.path, files[i]]))];
  const disk = new Map<string, Seen & { executable: boolean; also: string[] }>();
  const at = new Map<string, Seen & { executable: boolean }>();
  const obstacles = new Map<string, string[]>();
  for (const place of new Set([...had, ...wanted.keys()])) {
    const { file, inTheWay } = root.look(place);
    if (inTheWay.length) obstacles.set(place, inTheWay);
    if (!file) continue;
    const name = root.spelled(place, kind === "skill" ? place.split("/").length - target.split("/").length : 1);
    if (!disk.has(name)) disk.set(name, { path: name, ...beforeOf(file)!, also: [] });
    disk.get(name)!.also.push(place);
    at.set(place, disk.get(name)!);
  }
  const { write, remove, refuse } = planUpdate(before, [...disk.values()], after);
  const seen = (place: string) => {
    const file = at.get(place);
    return { name: file?.path ?? place, before: file ? { sha256: file.sha256, executable: file.executable } : null };
  };

  const goes = refuse.filter((p) => !wanted.has(p));
  const writes = [...write, ...refuse.filter((p) => wanted.has(p))].map((place): Write => {
    const { name, before: was } = seen(place);
    // Other capitals that the person gave to a file of the same version stay
    const path = had.has(place) ? name : place;
    const { data, executable } = wanted.get(place)!;
    return { path, data, executable, before: was, ...(name !== path && { from: name }) };
  });
  const removals = remove.map((place): Removal => ({ path: seen(place).name, before: seen(place).before! }));
  const keys = new Set([...wanted.keys()].map(pathKey));
  const leaves = new Set(removals.map((r) => pathKey(r.path)));
  return {
    writes, removals, replaces: refuse.filter((p) => wanted.has(p)).map((p) => seen(p).name),
    deletes: remove.filter((p) => !keys.has(pathKey(p))).map((p) => seen(p).name), stays: goes.map((p) => seen(p).name),
    inTheWay: [...new Set(writes.flatMap((w) => obstacles.get(w.path) ?? []))].filter((p) => !leaves.has(pathKey(p))),
  };
}

/** The plans of one command. `keepThem` says how the person keeps a file that has to go. */
export class Changes {
  readonly writes: Write[] = [];
  readonly removals: Removal[] = [];
  constructor(private readonly root: Root) {}

  /** Refuses what no answer can allow. The rest is for the question of the caller. */
  add(kind: Kind, target: string, base: Tracked[], files: FileContent[], next: Tracked[], keepThem: Line): Plan {
    const plan = planAt(this.root, kind, target, base, files, next);
    if (plan.stays.length) throw new Problem("conflict", stayText(plan.stays, keepThem));
    if (plan.inTheWay.length) throw new Problem("conflict", line`${listed(plan.inTheWay)} ${plan.inTheWay.length === 1 ? "stands" : "stand"} where the new version has something else. Nothing was changed. Move ${plan.inTheWay.length === 1 ? "it" : "them"} away, and run the command again.`);
    this.writes.push(...plan.writes);
    this.removals.push(...plan.removals);
    return plan;
  }
}
export const stayText = (paths: string[], keepThem: Line): Line =>
  line`${listed(paths)}: changed here, and the new version no longer has ${paths.length === 1 ? "it" : "them"}. Nothing was changed. Delete ${paths.length === 1 ? "it" : "them"} yourself, or ${keepThem}.`;

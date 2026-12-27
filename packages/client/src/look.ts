import * as fs from "node:fs";
import { join } from "node:path";
import { AGENTS, asText, isJunk, type FileContent, type Kind } from "../../core/src";
import type { Item } from "./api";
import type { Context } from "./login";
import { diffLines, type Hunk } from "./lines";
import { newIdOf, OLD_TRACKING, readOldTracking, skillName, type Outcome } from "./old";
import { overlap, samePlace, Workspace } from "./places";
import { lossesAt } from "./plan";
import { checkFiles, isProblem, Problem } from "./problem";
import type { Env } from "./settings";
import { line, listed, type Line } from "./text";
import { compare, placeOf, readTracking, seen, serverState, type Entry, type FileState, type Local, type Server } from "./tracking";
import { describe, linesOf, olderWays, oldText, orNull, takeAll, Work, type Where } from "./work";

// Commands that change nothing: status, diff and check.

export type ItemStatus = {
  id: string; name: string | null; kind: Kind; version: number; currentVersion: number | null; targets: string[]; local: Local; server: Server;
  /** Files that differ, with the place where they lie. */
  files: { path: string; state: FileState["state"] }[];
  notes: Line[]; clean: boolean;
};
/** `account` is its name, or null when it has none or nobody is signed in. With a read link nobody is. */
export type Status = { server: string; signedIn: boolean; readLink: boolean; account: string | null; items: ItemStatus[]; old: { file: string; outcome: Outcome; note: Line }[]; clean: boolean };

/** Outcomes where an entry of 4.x waits for the person. The others never become a link. */
const OPEN: Outcome[] = ["pull", "push", "same", "place", "choose", "settle", "missing"];

export async function status(context: Context, where: Where): Promise<Status> {
  const work = await Work.open(context, where);
  try {
    // Also without links: a login that was saved here may have ended on the server
    const me = work.session.token === null ? null : await work.api.me();
    const now = await work.now(work.entries);
    const items: ItemStatus[] = [];
    for (const entry of work.entries) {
      let at = now.get(entry.id) ?? null;
      const { copies, local } = work.state(entry, true);
      const mayMove = entry.kind !== "skill" && work.ws.place === "project";
      // The item can change or go after the list was read, so all that is said about it comes from one answer
      let item: Item | null = null;
      if (at && (serverState(entry, at) === "older" || (mayMove && at.updatedAt !== entry.updatedAt))) at = item = await work.api.item(entry.id).catch(orNull);
      const server = serverState(entry, at);
      const notes: Line[] = [];
      if (item && server === "older") notes.push(line`The server went back to an older version, or someone changed the tracking file. ${olderWays(work.ws, item.version, entry, lossesAt(work.ws.root, entry, item.files).stays)}`);
      if (at && at.collectionId !== entry.collectionId) notes.push(line`It was moved to another collection. The next push asks before it saves there.`);
      if (item && mayMove && item.updatedAt !== entry.updatedAt) {
        const { repositoryPath, files } = item;
        const named = repositoryPath === null ? null : [repositoryPath, files[0].path].filter(Boolean).join("/");
        if (named !== null && !entry.targets.some((t) => samePlace(t, named))) notes.push(line`The server names another place for it now: ${named}. The files here are never moved automatically.`);
      }
      if (entry.unconfirmed) notes.push(line`Linked by version 4. The first write asks once.`);
      const by = work.holder(entry.targets, entry);
      if (by) notes.push(line`May hold values that were filled in, so it is not pushed. ${await work.withoutValues(by)}`);
      // A pull leaves a file alone that the link does not track, and writes one copy at a time
      else if (server === "same" && local !== "missing") for (const { target, states } of copies) if (states.some((s) => s.state === "changed" || s.state === "missing")) notes.push(line`To undo your changes, run ${work.ws.command("pull", { at: target, replace: true })}.`);
      items.push({
        id: entry.id, name: at?.name ?? null, kind: entry.kind, version: entry.version, currentVersion: at?.version ?? null, targets: entry.targets, local, server, notes,
        files: copies.flatMap((c) => c.states.filter((s) => s.state !== "unchanged").map((s) => ({ path: placeOf(entry.kind, c.target, s.path), state: s.state }))),
        clean: local === "unchanged" && server === "same",
      });
    }
    const old = (await work.old()).map(({ entry, outcome }) => ({ file: entry.file, outcome, note: oldText(work.ws, entry.file, outcome) }));
    const hidden = [...items.filter((i) => i.server === "gone").map((i) => i.targets[0]), ...old.filter((o) => o.outcome === "gone" && !work.linkAt(o.file)).map((o) => o.file)];
    // Without a login nobody knows whether an item is gone, so a link of 4.x to it is not settled either
    const isHidden = hidden.length > 0 && work.session.token === null;
    if (isHidden) work.tell(work.hiddenText(hidden));
    return { server: work.session.origin, signedIn: me?.actor === "token", readLink: me?.actor === "read_link", account: me?.actor === "token" ? me.name : null, items, old, clean: items.every((i) => i.clean) && !isHidden && !old.some((o) => OPEN.includes(o.outcome)) };
  } finally {
    work.close();
  }
}

export type FileDiff = { path: string; state: "only here" | "only on the server" | "changed" | "execute bit"; facts: Line | null; hunks: Hunk[] | null };
/**
 * `unavailable`: nothing was compared, and `name` and `version` are null. The server does not show the item, or `note` has another
 * reason. For a link of 4.x `kind` is null too.
 */
export type ItemDiff = { id: string; name: string | null; kind: Kind | null; version: number | null; target: string; files: FileDiff[]; unavailable?: true; note?: Line };

/** The files here against the current version on the server. `-` is the server, `+` is here. */
export async function diff(context: Context, options: Where & { what?: string[] }): Promise<ItemDiff[]> {
  const work = await Work.open(context, options);
  try {
    const out: ItemDiff[] = [];
    const what = (options.what ?? []).map((typed) => ({ typed, target: work.ws.target(typed) }));
    const hits = (target: string, id: string) => what.filter((w) => w.typed === id || (w.target !== null && (samePlace(w.target, target) || w.target.startsWith(`${target}/`))));
    const used = new Set<object>();
    const hidden: string[] = [];
    const add = async (id: string, kind: Kind, target: string, paths: string[]) => {
      const { item, files } = await work.api.version(id);
      const all = kind === "skill" && work.ws.root.exists(target) ? work.ws.root.list(target).files : [];
      // A single file has one place, whatever name each side has for it
      const here = work.readAt(kind, target, kind === "skill" ? [...new Set([...paths, ...files.map((f) => f.path), ...all])] : [files[0].path]);
      const list = compareFiles(kind, files, here);
      if (list.length) out.push({ id, name: item.name, kind, version: item.version, target, files: list });
    };
    for (const entry of work.entries) for (const target of entry.targets) {
      const named = hits(target, entry.id);
      if (what.length && !named.length) continue;
      named.forEach((w) => used.add(w));
      if (work.holder([target], entry)) work.tell(line`${target} may hold values that were filled in. They show as differences.`);
      try {
        await add(entry.id, entry.kind, target, entry.files.map((f) => f.path));
      } catch (error) {
        if (!isProblem(error, "not_found")) throw error;
        if (named.length) throw work.notShown(target);
        hidden.push(target);
        out.push({ id: entry.id, name: null, kind: entry.kind, version: null, target, files: [], unavailable: true });
      }
    }
    for (const { entry, server, target, outcome } of await work.old((e) => !what.length || what.some((w) => w.target !== null && (samePlace(w.target, e.file) || samePlace(`${w.target}/SKILL.md`, e.file))))) {
      what.filter((w) => w.target !== null && (samePlace(w.target, entry.file) || samePlace(`${w.target}/SKILL.md`, entry.file))).forEach((w) => used.add(w));
      if (server && target !== undefined) {
        await add(server.item.id, server.item.kind, target, []);
        continue;
      }
      // A newer link has the place, and its files were compared above
      if (work.linkAt(entry.file)) continue;
      const note = outcome === "gone" ? undefined : oldText(work.ws, entry.file, outcome);
      if (what.length) throw note ? new Problem("old_link", note) : work.notShown(entry.file);
      if (!note) hidden.push(entry.file);
      out.push({ id: newIdOf(entry.id), name: null, kind: null, version: null, target: entry.file, files: [], unavailable: true, ...(note && { note }) });
    }
    if (hidden.length) work.tell(work.hiddenText(hidden));
    const unknown = what.filter((w) => !used.has(w));
    if (unknown.length) throw new Problem("not_linked", line`${listed(unknown.map((w) => w.typed))} is not linked here. ${work.ws.command("status")} shows what is.`);
    return out;
  } finally {
    work.close();
  }
}

/** Whether anything is linked there. Without a link, `diff` has compared nothing. */
export function hasLinks(where: Where, env: Env = process.env): boolean {
  const { root, tracking, place } = Workspace.open(where.cwd, where.user ?? false, env);
  const textAt = (path: string) => { const file = root.read(path); return file && Buffer.from(file.data).toString("utf8"); };
  const [now, old] = [textAt(tracking), place === "project" ? textAt(OLD_TRACKING) : null];
  return (now !== null && readTracking(now, null, tracking).items.length > 0) || (old !== null && readOldTracking(old).length > 0);
}

function compareFiles(kind: Kind, before: FileContent[], after: FileContent[]): FileDiff[] {
  const old = seen(before).map((f) => ({ ...f, size: 0, executable: f.executable ?? false }));
  return compare(old, seen(after)).filter((s) => s.state !== "unchanged").map(({ path, state }) => {
    const [a, b] = [before.find((f) => f.path === path), after.find((f) => f.path === path)];
    const [x, y] = [a ? asText(a.data) : "", b ? asText(b.data) : ""];
    const bytes = a && b && Buffer.from(a.data).equals(b.data);
    return {
      path, state: state === "new" ? "only here" as const : state === "missing" ? "only on the server" as const : bytes ? "execute bit" as const : "changed" as const,
      facts: b ? describe(kind, [b]).lines[0] : null, hunks: x === null || y === null ? null : diffLines(x, y),
    };
  });
}

// ---- check: without the network

export type Checked = {
  target: string; kind: Kind;
  /** What an agent or the server would not take. */
  problems: Line[];
  /** What differs from the linked version. An edited file is no broken one, so this is apart from the problems. */
  changes: { files: { path: string; state: FileState["state"] }[]; note: Line } | null;
  notes: Line[];
};

/** Every item that lies at a place of install-paths.json, or at the named ones: the rules, the limits and the links. */
export function check(options: Where & { what?: string[] }, env: Env = process.env, platform: NodeJS.Platform = process.platform): Checked[] {
  const ws = Workspace.open(options.cwd, options.user ?? false, env, platform);
  const tracking = ws.root.read(ws.tracking);
  const entries = tracking ? readTracking(Buffer.from(tracking.data).toString("utf8"), null, ws.tracking).items : [];
  const places = new Map<string, Kind>();
  for (const { kind, targets } of entries) for (const target of targets) places.set(target, kind);
  const named = options.what?.map((typed) => ({ typed, target: ws.inside(typed) })) ?? [];
  for (const [target, kind] of find(ws, named.map((n) => n.target))) if (!places.has(target)) places.set(target, kind);
  let wanted = [...places];
  if (named.length) {
    wanted = named.flatMap(({ typed, target }) => {
      const below = [...places].filter(([p]) => samePlace(p, target) || p.startsWith(`${target}/`) || target.startsWith(`${p}/`));
      if (below.length) return below;
      if (!ws.root.exists(target)) throw new Problem("missing", line`${typed} does not exist.`);
      const kind = ws.root.isFolder(target) ? "skill" : ws.kindAt(target);
      if (!kind) throw new Problem("no_place", line`${typed} is not a place that an agent reads.`);
      return [[target, kind] as [string, Kind]];
    });
  }
  return wanted.map(([target, kind]) => checkOne(ws, target, kind, entries.find((e) => e.targets.includes(target))));
}

function checkOne(ws: Workspace, target: string, kind: Kind, entry: Entry | undefined): Checked {
  const problems: Line[] = [];
  const notes: Line[] = [];
  let changes: Checked["changes"] = null;
  const attempt = (work: () => void) => {
    try {
      work();
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      problems.push(error.line);
    }
  };
  let files: FileContent[] = [];
  let isRead = false;
  attempt(() => {
    const listed = kind === "skill" && ws.root.isFolder(target) ? ws.root.list(target) : { files: [target.split("/").at(-1)!], junk: [] };
    if (listed.junk.length) notes.push(line`Files of the system, of git or of a command that was stopped are never pushed: ${listed.junk.join(", ")}.`);
    files = listed.files.flatMap((path) => {
      const file = ws.root.read(placeOf(kind, target, path));
      return file ? [{ ...file, path }] : [];
    });
    isRead = true;
    if (!files.length) {
      if (!entry) problems.push(line`There is no file in ${target}.`);
      return;
    }
    checkFiles(target, kind, files);
    ws.check({ id: "", kind, name: target }, files, target, kind === "skill" ? skillName(files) : undefined);
  });
  // Without all of the files nobody knows which ones are missing
  if (entry && isRead) {
    // The name on disk may differ from the one in the version, when the person chose another place for a single file
    const here = kind === "skill" ? files : files.map((f) => ({ ...f, path: entry.files[0].path }));
    const states = compare(entry.files, seen(here)).filter((s) => s.state !== "unchanged");
    if (states.length) changes = {
      files: states.map(({ path, state }) => ({ path, state })),
      note: line`Differs from the linked version: ${states.map((s) => `${s.path} (${s.state})`).join(", ")}. Push it, or take the server's files with ${takeAll(ws, entry)}.`,
    };
  }
  if (files.length) {
    // Nobody sees them in a review, and an agent may follow what they say
    const { lines, findings, apart } = describe(kind, files, "hidden_character");
    for (const path of new Set(apart.map((f) => f.path))) problems.push(line`${placeOf(kind, target, path)} has hidden characters${linesOf(apart.filter((f) => f.path === path))}. An agent reads them, and a person does not see them. Take them out.`);
    if (findings.length) notes.push(...lines.filter((_, i) => findings.some((f) => f.path === files[i].path)));
  }
  return { target, kind, problems, changes, notes };
}

const MOST_FOLDERS = 20_000;
const KINDS: Kind[] = ["skill", "agent", "mcp", "instructions"];
/**
 * The places in a project or a home folder where something lies. A folder of an agent is walked as far as a pattern leads, below
 * any folder when the pattern says so. Other folders with a dot hold copies, caches and tools: who wants one checked names it.
 * With `only`, the way to these places and what lies below them.
 */
function find(ws: Workspace, only: string[]): [string, Kind][] {
  return [...ws.root.bases].flatMap(([prefix, base]) => findBelow(ws, prefix, base, only));
}
function findBelow(ws: Workspace, prefix: string, base: string, only: string[]): [string, Kind][] {
  const patterns = [...new Set([...AGENTS.values()].flatMap((a) => KINDS.flatMap((kind) => a.patterns(ws.place, kind).map((p) => p.pattern))))]
    .filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  const anywhere = patterns.filter((p) => p.startsWith("**/")).map((p) => p.slice(3));
  const atRoot = [...patterns.filter((p) => !p.startsWith("**/")), ...anywhere];
  const out: [string, Kind][] = [];
  let folders = 0;
  // `tool` is the path from the first folder that a pattern names
  const walk = (folder: string, tool: string, known: string[]) => {
    if (++folders > MOST_FOLDERS) throw new Problem("limit_exceeded", line`${ws.folder} has too many folders to look through. Name the places to check.`, { limit: "folders", max: MOST_FOLDERS, actual: folders });
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(join(base, folder), { withFileTypes: true });
    } catch { /* A folder that this person cannot read holds nothing for an agent of theirs */ }
    const holdsSkills = known.includes(`${tool}<name>/**`);
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = folder + e.name;
      if (only.length && !only.some((target) => overlap(prefix + path, target))) continue;
      if (holdsSkills) {
        if ((e.isDirectory() || e.isSymbolicLink()) && fs.existsSync(join(base, path, "SKILL.md"))) out.push([prefix + path, "skill"]);
      } else if (e.isDirectory()) {
        if (e.name === "node_modules" || isJunk(e.name)) continue;
        const inside = `${tool}${e.name}/`;
        const leads = known.some((p) => {
          const fixed = p.split(/<name>|\*/)[0];
          return fixed.startsWith(inside) || (fixed.includes("/") && inside.startsWith(fixed));
        });
        if (leads) walk(`${path}/`, inside, known);
        else if (!tool && ws.place === "project" && !e.name.startsWith(".")) walk(`${path}/`, "", anywhere);
      } else {
        const kind = ws.kindAt(prefix + path);
        if (kind) out.push([prefix + path, kind]);
      }
    }
  };
  walk("", "", atRoot);
  return out;
}

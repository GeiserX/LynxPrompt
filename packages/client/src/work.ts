import * as fs from "node:fs";
import { dirname, join, sep } from "node:path";
import { manifestOf, pathKey, reviewOf, type FileContent, type Finding, type Kind } from "../../core/src";
import { Api, type Item, type Summary } from "./api";
import { beforeOf, leftBehind, type Before, type Removal, type Write } from "./files";
import { openSession, type Context, type Session } from "./login";
import { beforeAsking, moveOf, newIdOf, OLD_TRACKING, readOldTracking, skillName, type Moved, type OldEntry } from "./old";
import { overlap, samePlace, Workspace } from "./places";
import { isProblem, Problem } from "./problem";
import type { Approval } from "./settings";
import { commandText, count, line, listed, sizeOf, type Line } from "./text";
import { clashes, compare, localState, pathsOf, placeOf, readTracking, seen, TRACKING, trackingText, type Entry, type FileState, type Local } from "./tracking";

// What pull, push, status and diff share: one session, one folder, its links
// and the answers that the person gave before.

export type Where = { cwd: string; user?: boolean };
export type Copy = { target: string; files: FileContent[]; states: FileState[]; junk: string[] };
/** An entry of 4.x that has no link yet, with what became of it. */
export type Old = Moved & { entry: OldEntry; server: { item: Item; files: FileContent[] } | null; disk: Uint8Array | null };

export class Work {
  entries: Entry[] = [];
  /** The tracking file as this command read it. */
  private read: { text: string; before: Before } | null = null;
  private constructor(readonly context: Context, readonly session: Session, readonly ws: Workspace) {}

  static async open(context: Context, where: Where, session?: Session): Promise<Work> {
    const ws = Workspace.open(where.cwd, where.user ?? false, context.settings.env);
    const work = new Work(context, session ?? (await openSession(context)), ws);
    const file = ws.root.read(ws.tracking);
    if (file) {
      work.read = { text: Buffer.from(file.data).toString("utf8"), before: beforeOf(file)! };
      work.entries = readTracking(work.read.text, work.session.origin, ws.tracking).items;
    }
    return work;
  }
  get api(): Api { return this.session.api; }
  tell(text: Line): void { this.context.ui.tell(text); }

  /** For a server, something private and something that does not exist are the same answer. So the text names both ways on. */
  hiddenText(names: string[]): Line {
    const { origin, token } = this.session;
    const one = names.length === 1;
    return token === null
      ? line`${origin} does not show ${listed(names)} without a login. If ${one ? "it is" : "they are"} private, run ${commandText("login", { server: origin })} first.`
      : line`${origin} does not show ${listed(names)} to you. ${one ? "It may be gone, or it needs" : "They may be gone, or they need"} another login.`;
  }
  notShown(...names: string[]): Problem { return new Problem("not_found", this.hiddenText(names)); }

  // ---- what lies here

  /** The link that has this place: a file, or the folder of a skill with all that is in it. */
  linkAt(place: string): { entry: Entry; target: string } | null {
    for (const entry of this.entries) {
      const target = entry.targets.find((t) => samePlace(t, place) || (entry.kind === "skill" && samePlace(t, place.slice(0, t.length)) && place[t.length] === "/"));
      if (target !== undefined) return { entry, target };
    }
    return null;
  }

  /** The files of an entry at each target. `all` also lists the files that the link does not track. */
  copies(entry: Pick<Entry, "kind" | "targets" | "files">, all: boolean): Copy[] {
    return entry.targets.map((target) => {
      const paths = entry.files.map((f) => f.path);
      let junk: string[] = [];
      if (all && entry.kind === "skill" && this.ws.root.exists(target)) {
        const found = this.ws.root.list(target);
        junk = found.junk;
        paths.push(...found.files.filter((path) => !paths.includes(path)));
      }
      const files = this.readAt(entry.kind, target, paths);
      return { target, files, junk, states: compare(entry.files, seen(files)) };
    });
  }
  /** The copies of an entry, and what differs in them from the link. With `all`, a file that the link does not know yet is a change too. `only`: the copies differ, and this one alone is not as the link says. */
  state(entry: Entry, all: boolean): { copies: Copy[]; local: Local; only: Copy | null } {
    const copies = this.copies(entry, all);
    const same = copies.every((c) => JSON.stringify(seen(c.files)) === JSON.stringify(seen(copies[0].files)));
    const local = localState(copies.map((c) => c.states), same);
    const odd = copies.filter((c) => c.states.some((s) => s.state !== "unchanged"));
    return { copies, only: local === "copies differ" && odd.length === 1 ? odd[0] : null, local: all && local === "unchanged" && copies[0].states.some((s) => s.state === "new") ? "changed" : local };
  }
  /** The files that lie at these paths, each once and with the name that the disk has for it. */
  readAt(kind: Kind, target: string, paths: string[]): FileContent[] {
    const { root } = this.ws;
    if (kind !== "skill") {
      const { file } = root.look(target);
      return file ? [{ ...file, path: paths[0] }] : [];
    }
    const found = new Map<string, FileContent>();
    for (const path of paths) {
      const { file } = root.look(placeOf(kind, target, path));
      if (!file) continue;
      const name = root.spelled(file.path, path.split("/").length).slice(target.length + 1);
      if (!found.has(name)) found.set(name, { ...file, path: name });
    }
    return [...found.values()];
  }

  // ---- what the server has

  /** The kind of an item never changes, so another one in the link is a mistake in the tracking file. */
  sameKind(item: Item, entry: Entry): void {
    if (item.kind !== entry.kind) throw new Problem("tracking", line`${item.name} is of the kind ${item.kind}, and the tracking file says ${entry.kind}. Repair ${this.ws.tracking}, or restore it from git.`);
  }

  /** The items of the links as they are now. One request per collection, and one for each item that is not in the list. */
  async now(entries: Entry[]): Promise<Map<string, Summary | null>> {
    const found = new Map<string, Summary | null>();
    for (const collection of new Set(entries.map((e) => e.collectionId))) {
      if (entries.filter((e) => e.collectionId === collection).length < 2) continue;
      const items = await this.api.items({ collection }).catch(orNull);
      for (const item of items ?? []) found.set(item.id, item);
    }
    for (const { id } of entries) if (!found.has(id)) found.set(id, await this.api.item(id).catch(orNull));
    return found;
  }

  // ---- links of 4.x

  /** Entries of `blueprints.yml` without a link of version 5, each compared with the disk and the server as they are now. */
  async old(only?: (entry: OldEntry) => boolean): Promise<Old[]> {
    if (this.ws.place !== "project") return [];
    const file = this.ws.root.read(OLD_TRACKING);
    if (!file) return [];
    const out: Old[] = [];
    const links = [...this.entries];
    for (const entry of readOldTracking(Buffer.from(file.data).toString("utf8"))) {
      const id = newIdOf(entry.id);
      const linked = links.find((e) => e.id === id);
      const target = entry.file.replace(/\/SKILL\.md$/, "");
      if (linked?.targets.some((t) => t === entry.file || (linked.kind === "skill" && t === target)) || (only && !only(entry))) continue;
      const early = beforeAsking(entry);
      const server = early ? null : await this.api.version(id).catch((error) => (isProblem(error, "bad_id") ? null : orNull(error)));
      const disk = early ? null : (this.ws.root.read(entry.file)?.data ?? null);
      const first = linked && this.ws.root.read(placeOf(linked.kind, linked.targets[0], linked.files[0].path));
      const moved = moveOf(entry, disk, server, { conflictFile: !early && this.ws.root.exists(`${entry.file}.remote`), linked, linkedDisk: first?.data ?? null });
      if (moved.link) links.splice(linked ? links.indexOf(linked) : links.length, linked ? 1 : 0, moved.link);
      out.push({ ...moved, entry, server, disk });
    }
    return out;
  }
  /** Makes the links that the comparison allows at once, and says what became of the other entries. */
  async takeOver(only?: (entry: OldEntry) => boolean): Promise<Old[]> {
    const old = await this.old(only);
    for (const { link, entry, outcome } of old) {
      if (link) this.put(link);
      this.tell(oldText(this.ws, entry.file, outcome));
    }
    return old;
  }

  // ---- values that were filled in
  //
  // The tracking file says where one may lie, in `filled` of its entries, and it
  // says so before the first such file is written. The file can come with a
  // repository, so the list only ever keeps something from being sent.

  /** The link to reset when values may lie in, above or below one of the places. Null when none can lie there. */
  holder(places: string[], entry: Entry | null): Linked | null {
    const holds = (e: Entry | null) => e?.filled?.some((f) => places.some((p) => overlap(f, p)));
    const by = holds(entry) ? entry : this.entries.find(holds);
    if (by) return entry && places.every((p) => entry.targets.includes(p)) ? entry : by;
    const old = this.oldFilled(entry).find((e) => places.some((t) => samePlace(e.target, t)));
    return old ? { id: newIdOf(old.id), targets: [old.target] } : null;
  }
  /** Entries of 4.x with values. A link of version 5 at the same place says itself whether some are left. */
  private oldFilled(entry: Entry | null): (OldEntry & { target: string })[] {
    const file = this.ws.place === "project" ? this.ws.root.read(OLD_TRACKING) : null;
    const all = file ? readOldTracking(Buffer.from(file.data).toString("utf8")).map((e) => ({ ...e, target: e.file.replace(/\/SKILL\.md$/, "") })) : [];
    return all.filter((e) => e.variables && !entry?.targets.some((t) => samePlace(t, e.target)));
  }
  /** Stops before anything from the places is sent, or becomes the base of what is sent. `files` are the ones in them that go. */
  async notFilled(places: string[], entry: Entry | null, files: string[] = []): Promise<void> {
    const stop = (more: Line) => new Problem("filled", line`${listed(places)} may hold values that were filled in, so nothing from there is sent. ${more} To send such a file on purpose, copy it to another place and push it from there.`);
    const by = this.holder(places, entry);
    if (by) throw stop(await this.withoutValues(by));
    const old = this.oldFilled(entry).find((e) => places.some((t) => overlap(e.target, t)));
    if (old) throw stop(line`Version 4 filled some into ${old.file}. Take them out there, and remove its entry from ${OLD_TRACKING}.`);
    await this.notFilledElsewhere([...places, ...files], stop);
  }
  /** Another project, around this one or in it, can have the same file. What its tracking file says only keeps something back, also when nobody can read it. */
  private async notFilledElsewhere(paths: string[], stop: (more: Line) => Problem): Promise<void> {
    const { ws, context: { settings: { env } } } = this;
    const plain = (path: string) => path.split(sep).join("/");
    const full = paths.map((path) => ws.absolute(path));
    const folders = new Set<string>();
    for (const path of full) for (let at = dirname(path); !folders.has(at); at = dirname(at)) {
      folders.add(at);
      if (ws.isHome(at)) break;
    }
    for (const folder of folders) {
      if (folder === ws.root.folder || !fs.existsSync(join(folder, ".lynxprompt"))) continue;
      const file = join(folder, TRACKING);
      let other: Workspace, by: Entry | undefined;
      try {
        other = Workspace.open(folder, ws.isHome(folder), env);
        const read = other.root.read(other.tracking);
        by = read ? readTracking(Buffer.from(read.data).toString("utf8"), null, file).items.find((e) => e.filled?.some((f) => full.some((path) => overlap(plain(other.absolute(f)), plain(path))))) : undefined;
      } catch (error) {
        throw stop(line`${file} may say more about this, but it cannot be read: ${error instanceof Problem ? error.line : String(error)}`);
      }
      if (by) throw stop(line`${file} says so. In ${folder}: ${await this.withoutValues(by, other)}`);
    }
  }
  /** Right before a request that sends `files`, which were read before. A pull names its places before it writes a value, so what they hold is known now. */
  async maySend(places: string[], entry: Entry | null, files: string[]): Promise<void> {
    const now = this.ws.root.read(this.ws.tracking);
    if ((now && Buffer.from(now.data).toString("utf8")) !== (this.read?.text ?? null)) throw new Problem("changed_meanwhile", line`Another command changed ${this.ws.tracking} meanwhile. Nothing was sent. Run the command again.`);
    await this.notFilled(places, entry, files);
  }
  async withoutValues(by: Linked, ws = this.ws): Promise<Line> {
    // The skill can have another name by now, and then its places are others too
    const now = await this.api.version(by.id).catch(() => undefined);
    return resetText(takeAll(ws, by, now));
  }
  /** The files in or at a place that are not the ones of the server, also ones that a stopped run may have left. `files` are those by their places. */
  private others(place: string, files: Map<string, string>): string[] {
    const { root } = this.ws;
    const paths = root.isFolder(place) ? root.list(place).files.map((path) => `${place}/${path}`) : root.exists(place) ? [place] : [];
    return [...paths.filter((path) => beforeOf(root.look(path).file)?.sha256 !== files.get(pathKey(path))), ...root.leftAt(place)];
  }

  /** Stops before places are linked that one tracking file cannot hold. `more` are the ones that a command is about to add, by what the person calls them. */
  noClash(more: { id: string; paths: string[] }[] = []): void {
    const clash = clashes([...this.entries.filter((e) => !more.some((m) => m.id === e.id)).map((e) => ({ id: e.id, paths: pathsOf(e, e.files) })), ...more]);
    if (clash.ids.length) throw new Problem("clash", line`${clash.ids.join(" and ")} would share ${listed(clash.paths)} on some disks. No file was changed. Move one of them, or give both folders the same capitals.`, clash);
  }

  put(...entries: Entry[]): void {
    this.entries = [...this.entries.map((e) => entries.find((n) => n.id === e.id) ?? e), ...entries.filter((n) => !this.entries.some((e) => e.id === n.id))];
  }

  // ---- answers

  approval(id: string, target: string): Approval {
    const { settings } = this.context;
    return settings.usable ? (settings.approvals().places[this.session.origin]?.[id]?.[this.ws.absolute(target)] ?? {}) : {};
  }
  /** The next command asks again when it cannot be kept. */
  approve(ids: Answers): void {
    if (!ids.some((i) => i.targets.length)) return;
    try {
      this.context.settings.changeApprovals(({ places }) => {
        const items = (places[this.session.origin] ??= {});
        for (const { id, targets, approval } of ids) for (const target of targets) {
          const at = this.ws.absolute(target);
          items[id] = { ...items[id], [at]: { ...items[id]?.[at], ...approval } };
        }
      });
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      this.tell(line`${error.line} Your answers are not remembered.`);
    }
  }

  /**
   * Remembers which copies come from the version of the link: the ones that hold its files and no other ones, and the `sure` ones. A copy that
   * git does not track stays old when git brings the others and the link. Without a note, a push only asks for the name of the copy.
   */
  note(entries: Entry[], sure: string[] = []): void {
    const { settings } = this.context;
    if (!settings.usable) return;
    const isWhole = (entry: Entry, target: string) => {
      try {
        return this.copies({ ...entry, targets: [target] }, true)[0].states.every((s) => s.state === "unchanged");
      } catch (error) {
        // What is wrong with it is said when its turn comes
        if (error instanceof Problem) return false;
        throw error;
      }
    };
    const found = entries.filter((e) => e.targets.length > 1)
      .map((e) => ({ e, targets: e.targets.filter((t) => this.approval(e.id, t).version !== e.version && (sure.includes(t) || isWhole(e, t))) })).filter((f) => f.targets.length);
    if (!found.length) return;
    try {
      settings.changeApprovals(({ places }) => {
        const items = (places[this.session.origin] ??= {});
        for (const { e, targets } of found) for (const at of targets.map((t) => this.ws.absolute(t))) items[e.id] = { ...items[e.id], [at]: { ...items[e.id]?.[at], version: e.version } };
      });
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
    }
  }
  /** The copies of a link that come from its version, as far as this machine knows. A file in another one can be left from an older version. */
  noted(entry: Entry): string[] { return entry.targets.filter((t) => this.approval(entry.id, t).version === entry.version); }

  // ---- writing

  private tracking(before = this.read?.before ?? null): Write {
    return { path: this.ws.tracking, data: Buffer.from(trackingText(this.session.origin, this.entries)), executable: before?.executable ?? false, before };
  }
  /**
   * Writes files, and the tracking file with the changed `entries` last. When
   * that fails, the entries are as before, so no later write of this command
   * records something that is not there. `done` runs when all is in place, also
   * when the person stopped the command meanwhile.
   */
  async write(entries: Entry[] = [], { writes, removals, first = [], reset }: Job = { writes: [], removals: [] }, done = () => {}): Promise<void> {
    const { root } = this.ws;
    const before = this.entries;
    const left = new Map<string, string[]>();
    let stopped = false;
    try {
      this.put(...first);
      const start = first.length ? this.tracking() : undefined;
      this.entries = before;
      this.put(...entries);
      this.noClash();
      const after = this.entries;
      // Read back, and only a place with nothing but the server's files is without values
      const last = () => {
        for (const place of reset?.places ?? []) left.set(place, this.others(place, reset!.files));
        const held = (filled: string[] = []) => filled.filter((place) => left.get(place)?.length !== 0);
        this.entries = after.map((entry) => ({ ...entry, filled: held(entry.filled).length ? held(entry.filled) : undefined }));
        return this.tracking(start && beforeOf(start));
      };
      const text = textOf(last());
      // Also when it stays the same: it tells whether another command changed the links meanwhile
      if (writes.length || removals.length || (text !== this.read?.text && (this.entries.length || this.read))) {
        ({ stopped } = await root.alone(() => root.write(writes, removals, last, start)));
        const now = this.tracking();
        this.read = { text: textOf(now), before: beforeOf(now)! };
      }
    } catch (error) {
      this.entries = before;
      throw error;
    }
    for (const [place, paths] of left) if (paths.length) this.tell(line`${place} may still hold values that were filled in, so nothing from there is sent. ${paths.length === 1 ? "This file is" : "These files are"} not the server's: ${listed(paths)}. Move ${paths.length === 1 ? "it" : "them"} away, and run the same command again.${leftBehind(paths)}`);
    done();
    const paths = [...writes, ...removals].map((w) => w.path);
    if (stopped) throw new Problem("stopped", line`Stopped. What was running is complete${paths.length ? line`: ${listed(paths)}` : ""}.`, { done: paths });
  }

  close(): void { this.api.connection.close(); }
}

type Answers = { id: string; targets: string[]; approval: Approval }[];
type Job = {
  writes: Write[]; removals: Removal[];
  /** Entries that have to stand in the tracking file before the first file is written, because it may hold values. */
  first?: Entry[];
  /** Places that hold no values any more when only `files` lie there: the digests by `pathKey` of the place. */
  reset?: { places: string[]; files: Map<string, string> };
};
const textOf = ({ data }: Write): string => Buffer.from(data).toString("utf8");
type Linked = Pick<Entry, "id" | "targets">;
type Now = { item: Pick<Item, "kind">; files: FileContent[] };
/** Where all copies of a link go. A skill that has another name now needs other folders, and the person agrees to that with `--yes`. */
export function placesNow({ targets }: Pick<Entry, "targets">, now?: Now): { to: string[]; yes?: true } {
  const skill = now?.item.kind === "skill" ? skillName(now.files) : undefined;
  const to = [...new Set(targets.map((t) => (skill === undefined ? t : [...t.split("/").slice(0, -1), skill].join("/"))))];
  return { to, ...(to.some((t) => !targets.includes(t)) && { yes: true as const }) };
}
/** The command that takes the server's files at every copy. It names all places, so it also works where nobody agreed to them yet. */
export const takeAll = (ws: Workspace, link: Linked, now?: Now): Line => ws.command("pull", { what: [link.id], ...placesNow(link, now), replace: true });
export const resetText = (command: Line): Line => line`To go on without the values, run ${command}. It replaces every copy with the server's files. If the server no longer has a file that is here, it asks before it deletes that file. \`--yes\` answers yes.`;

/** Both sides changed. `changed` are the files here. `stays` are the ones of them that the new version no longer has: with these, only one of the two ways works. `mayBeOld` as for `mayBeOldText`. */
export function conflictText(ws: Workspace, entry: Entry, now: { item: Item; files: FileContent[] }, changed: string[], stays: string[], at = entry.targets[0], mayBeOld = false): Line {
  const keep = ws.command("pull", { at, keep: true });
  const next = stays.length
    ? line`The new version no longer has ${fileList(stays)}, and a changed file is never deleted. Delete ${stays.length === 1 ? "it" : "them"} yourself.`
    : line`Then ${takeAll(ws, entry, now)} takes the server's files.`;
  return line`${now.item.name}: ${mayBeOld ? line`${at} differs from version ${entry.version}, and the server has version ${now.item.version}. ${unsure}` : "changed here and on the server."} Here: ${fileList(changed)}. Compare with ${ws.command("diff", { at })}. ${next} Or ${keep} keeps only the files that you changed, and ${mayBeOld ? line`a push that names ${at}` : "the next push"} replaces the server's with them.`;
}
const unsure = line`This copy may be out of date, or have changes of yours.`;
/** For the one copy that differs from the link, when `noted` does not have it. It can be an old one, and it can as well be a change of the person. */
export function mayBeOldText(ws: Workspace, { version }: Entry, { target, states }: Copy): Line {
  const more = states.filter((s) => s.state === "new").map((s) => s.path);
  const them = more.length === 1 ? "it" : "them";
  const all = states.filter((s) => s.state !== "unchanged").map((s) => s.path);
  return line`${target} differs from version ${version}: ${fileList(all)}. ${unsure} Compare with ${ws.command("diff", { at: target })}.${
    more.length < all.length ? line` To bring it up to date, run ${ws.command("pull", { at: target, replace: true })}. That undoes your changes there.` : ""}${
    more.length ? line` Version ${version} does not have ${fileList(more)}. A pull leaves ${them} there, so delete ${them} if you do not need ${them}.` : ""}`;
}
/** `stays` as for `conflictText`. */
export const olderText = (ws: Workspace, at: { name: string; version: number }, entry: Entry, stays: string[]): Line =>
  line`${at.name}: the server has version ${at.version}, and this folder has version ${entry.version}. The server went back to an older version, or someone changed the tracking file. Compare with ${ws.command("diff", { at: entry.targets[0] })}. ${olderWays(ws, at.version, entry, stays)}`;
/** The ways on from there. */
export const olderWays = (ws: Workspace, version: number, entry: Entry, stays: string[]): Line =>
  line`${ws.command("pull", { at: entry.targets[0], keep: true })} links your files to version ${version} for the next push, and ${stays.length ? line`to take the server's files, first delete ${fileList(stays)} yourself. The server does not have ${stays.length === 1 ? "it" : "them"}, and a changed file is never deleted` : line`${takeAll(ws, entry)} takes the server's files`}.`;

export const orNull = (error: unknown): null => {
  if (isProblem(error, "not_found")) return null;
  throw error;
};

export function oldText(ws: Workspace, file: string, outcome: Moved["outcome"]): Line {
  const run = (name: string, more = {}) => ws.command(name, { at: file, ...more });
  // A fresh clone may have the link without the file
  const stays = (text: string): Line => {
    try {
      if (!ws.root.exists(file)) return "" as Line;
    } catch { /* Behind a link nothing is read, and nothing is changed */ }
    return line`${text}`;
  };
  const say: Record<Moved["outcome"], () => Line> = {
    same: () => line`${file}: linked in version 4, and it is the current version.`,
    push: () => line`${file}: linked in version 4, and changed here since then.`,
    place: () => line`${file}: a second place of an item that is linked already.`,
    pull: () => line`${file}: linked in version 4, and the server has a newer version. Get it with ${run("pull")}.`,
    choose: () => line`${file}: linked in version 4, and it differs from the server. Compare with ${run("diff")}. Then take the server's files with ${run("pull", { replace: true })}, or keep yours with ${run("pull", { keep: true })}.`,
    settle: () => line`${file}: ${file}.remote holds a conflict of version 4 that nobody has resolved. Merge both files into ${file}, delete ${file}.remote, and run the command again.`,
    missing: () => line`${file}: linked in version 4, and the file is gone. To have it again, run ${run("pull")}.`,
    gone: () => line`${file}: the server does not show its item to you.${stays(" The file stays as it is.")}`,
    retired: () => line`${file}: came from a built-in template of version 4. Those are gone${stays(", and the file stays as it is")}.`,
    no_place: () => line`${file}: lies where no agent reads this kind of file, so it is no longer linked.${stays(" It stays as it is.")}`,
    ignored: () => line`${file}: is not a path that version 5 uses. The entry is left out.`,
  };
  return say[outcome]();
}

// ---- questions

/** What a person has to agree to before a command goes on, and how a command without a terminal says it. */
export class Question {
  readonly about: Line[] = [];
  /** What a script does instead of an answer: a command, or a sentence. */
  readonly without: Line[] = [];
  /** Something that a general `--yes` answers, and something that it does not. */
  yes = false;
  private firm = false;
  /** `firm`: a general `--yes` does not count as an answer. */
  need(about: Line | Line[], firm = false): void {
    this.about.push(...[about].flat());
    if (firm) this.firm = true;
    else this.yes = true;
  }
  /** With `yes`, what it agreed to is told and not asked. `anyway` is told also when there is nothing to ask. */
  async settle(work: Work, ask: Line, context: Line[], yes = false, anyway: Line[] = []): Promise<void> {
    if (!this.firm && (yes || !this.yes)) return [...anyway, ...this.about].forEach((text) => work.tell(text));
    const answer = await work.context.ui.ask(ask, [...context, ...this.about]);
    if (answer) return;
    if (answer === false) throw new Problem("declined", line`Nothing was changed.`);
    throw new Problem("needs_answer", [...context, ...this.about, line`Nobody answered, so nothing was changed.`, ...this.without].join("\n") as Line);
  }
}

/** The files of an item for a person: size, execute bit and what was found in them. `apart` is a fact that the caller tells by itself. */
export function describe(kind: Kind, files: FileContent[], apart?: string): { lines: Line[]; findings: Finding[]; apart: Finding[] } {
  const all = reviewOf(kind, files, { itemId: null, version: null }).findings;
  const findings = all.filter((f) => f.fact !== apart);
  const FACTS: Record<string, string> = {
    script: "a script", executable: "can be executed", binary: "not text", hook: "sets a hook", mcp_command: "starts an MCP server", shell_line: "runs a shell line",
    hidden_character: "hidden characters", secret_like_text: "looks like a secret", secret_file_name: "a name that usually means a password or key",
    unclear_frontmatter: "frontmatter that other programs may read differently",
  };
  const lines = files.map((file) => {
    const facts = [...new Set(findings.filter((f) => f.path === file.path).map((f) => f.fact))].map((fact) =>
      `${FACTS[fact] ?? fact}${linesOf(findings.filter((f) => f.path === file.path && f.fact === fact))}`);
    return line`    ${file.path}  ${sizeOf(file.data.length)}${facts.length ? `  ${facts.join(", ")}` : ""}`;
  });
  return { lines, findings, apart: all.filter((f) => f.fact === apart) };
}
/** Where one fact stands in one file. */
export function linesOf(found: Finding[]): Line {
  const at = found.filter((f) => f.line !== null).map((f) => f.line!);
  return (at.length ? ` (line ${at.slice(0, 5).join(", ")}${at.length > 5 ? " …" : ""})` : "") as Line;
}

export const titleOf = (item: Pick<Item, "name" | "kind">, version?: number): Line => line`${item.name} (${item.kind}${version === undefined ? "" : `, version ${version}`})`;
/** For a message. A question names every file, with `listed`. */
export const fileList = (files: string[]): Line => (files.length > 12 ? line`${listed(files.slice(0, 12))} and ${count(files.length - 12, "more", "more")}` : listed(files));
export const entriesOf = (files: FileContent[]) => manifestOf(files).files;

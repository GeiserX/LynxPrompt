import { sep } from "node:path";
import { manifestOf, pathKey, reviewOf, type FileContent, type Finding, type Kind } from "../../core/src";
import { Api, type Item, type Summary } from "./api";
import { beforeOf, type Before, type Removal, type Write } from "./files";
import { openSession, type Context, type Session } from "./login";
import { beforeAsking, moveOf, newIdOf, OLD_TRACKING, readOldTracking, type Moved, type OldEntry } from "./old";
import { samePlace, Workspace } from "./places";
import { isProblem, Problem } from "./problem";
import type { Approval } from "./settings";
import { count, line, listed, sizeOf, type Line } from "./text";
import { clashes, compare, pathsOf, placeOf, readTracking, seen, trackingText, type Entry, type FileState } from "./tracking";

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

  // ---- what lies here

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
      this.tell(oldText(entry.file, outcome));
    }
    return old;
  }

  // ---- values that were filled in
  //
  // A place that may hold one is marked on this machine before the first such
  // file is written, see `write`. Until `clearFilled` nothing from there is sent.

  /**
   * The item whose values may lie in one of the places: by the link, by a mark
   * of this machine, or by version 4 at a place that the link does not have.
   */
  filledBy(targets: string[], entry: Entry | null): string | null {
    if (entry?.filled) return entry.id;
    const places = targets.map((t) => this.ws.absolute(t));
    const mark = this.marks().find((m) => places.some((p) => samePlace(m.at, p) || isWithin(m.at, p) || isWithin(p, m.at)));
    if (mark) return entry?.id ?? mark.id;
    const unlinked = targets.filter((t) => !entry?.targets.includes(t));
    const file = this.ws.place === "project" ? this.ws.root.read(OLD_TRACKING) : null;
    const old = file && readOldTracking(Buffer.from(file.data).toString("utf8")).find((e) => e.variables && unlinked.some((t) => samePlace(e.file, t) || samePlace(e.file, `${t}/SKILL.md`)));
    return old ? newIdOf(old.id) : null;
  }
  /** Stops before anything from the places is sent, or becomes the base of what is sent. */
  notFilled(targets: string[], entry: Entry | null): void {
    const id = this.filledBy(targets, entry);
    if (id === null) return;
    throw new Problem("filled", line`${listed(targets)} may hold values that were filled in on this machine, so nothing from there is sent. ${this.plainText(id, targets[0])} To send such a file on purpose, copy it to another place and push it from there.`);
  }
  /** How a person goes on without the values. */
  plainText(id: string, target: string): Line {
    return line`To go on without the values, run lynxp pull ${id}${this.entries.some((e) => e.id === id) ? "" : ` --to ${target}`} --replace: it writes the files of the server over every copy.`;
  }
  private marks(): { id: string; at: string }[] {
    const { settings } = this.context;
    if (!settings.usable) return [];
    return Object.values(settings.approvals().places).flatMap((items) => Object.entries(items).flatMap(([id, places]) => Object.keys(places).filter((at) => places[at].filled).map((at) => ({ id, at }))));
  }
  /** The marked places of an item in this folder. */
  marked(id: string): string[] {
    return this.marks().filter((m) => m.id === id).map((m) => this.ws.target(m.at)).filter((t) => t !== null);
  }
  /**
   * After the files of the server were written over every place: reads them
   * back, and only then forgets that values were there. A place with any other
   * file stays marked, because nobody knows what is in it.
   */
  async clearFilled(entry: Entry, files: FileContent[], places: string[]): Promise<void> {
    const { root } = this.ws;
    const wanted = new Map(files.map((f) => [f.path, beforeOf(f)!.sha256]));
    const other = (target: string): string[] => {
      const isFolder = entry.kind === "skill" && root.isFolder(target);
      const names = isFolder ? root.list(target).files : root.exists(target) ? [files[0].path] : [];
      const here = new Map(this.readAt(isFolder ? "skill" : "instructions", target, names).map((f) => [f.path, beforeOf(f)!.sha256]));
      return names.filter((path) => here.get(path) !== wanted.get(path)).map((path) => placeOf(isFolder ? "skill" : "instructions", target, path));
    };
    const left = new Map<string, string[]>();
    const { filled: _, ...plain } = entry;
    const { stopped } = await root.alone(() => {
      for (const target of places) left.set(target, other(target));
      if (entry.filled && entry.targets.every((t) => !left.get(t)?.length)) {
        const before = this.entries;
        this.entries = before.map((e) => (e.id === entry.id ? plain : e));
        try {
          root.write([], [], this.tracking());
        } catch (error) {
          this.entries = before;
          throw error;
        }
        this.read = this.asRead();
      }
      const clean = places.filter((t) => !left.get(t)!.length).map((t) => this.ws.absolute(t));
      this.context.settings.changeApprovals(({ places: all }) => {
        for (const items of Object.values(all)) for (const marks of Object.values(items)) for (const at of clean) delete marks[at]?.filled;
      });
    });
    for (const [target, paths] of left) if (paths.length) this.tell(line`${target} may still hold values that were filled in, so nothing from there is sent. These files are not the ones of the server: ${listed(paths)}. Move them away, and run lynxp pull ${entry.id} --replace again.`);
    if (stopped) throw interrupted([]);
  }

  /** Stops before places are linked that one tracking file cannot hold. `more` are the ones that a command is about to add, by what the person calls them. */
  noClash(more: { id: string; paths: string[] }[] = []): void {
    const clash = clashes([...this.entries.filter((e) => !more.some((m) => m.id === e.id)).map((e) => ({ id: e.id, paths: pathsOf(e, e.files) })), ...more]);
    if (clash.ids.length) throw new Problem("clash", line`${clash.ids.join(" and ")} would share ${listed(clash.paths)} on some disks. Nothing was changed. Move one of them, or give both folders the same capitals.`, clash);
  }

  put(entry: Entry): void {
    const at = this.entries.findIndex((e) => e.id === entry.id);
    if (at < 0) this.entries.push(entry);
    else this.entries[at] = entry;
  }

  // ---- answers

  approval(id: string, target: string): Approval {
    const { settings } = this.context;
    return settings.usable ? (settings.approvals().places[this.session.origin]?.[id]?.[this.ws.absolute(target)] ?? {}) : {};
  }
  private remember(ids: Answers): void {
    this.context.settings.changeApprovals(({ places }) => {
      const items = (places[this.session.origin] ??= {});
      for (const { id, targets, approval } of ids) for (const target of targets) {
        const at = this.ws.absolute(target);
        items[id] = { ...items[id], [at]: { ...items[id]?.[at], ...approval } };
      }
    });
  }
  /** Recorded after the work is done. The next command asks again when it cannot be kept. */
  approve(ids: Answers): void {
    if (!ids.some((i) => i.targets.length)) return;
    try {
      this.remember(ids);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      this.tell(line`${error.line} The files are in place, but your answers are not remembered.`);
    }
  }

  // ---- writing

  private tracking(): Write {
    const data = Buffer.from(trackingText(this.session.origin, this.entries));
    return { path: this.ws.tracking, data, executable: this.read?.before.executable ?? false, before: this.read?.before ?? null };
  }
  private asRead() {
    const last = this.tracking();
    return { text: Buffer.from(last.data).toString("utf8"), before: beforeOf(last)! };
  }
  /**
   * Writes files, and the tracking file with the changed `entries` last. When
   * that fails, the entries are as before, so no later write of this command
   * records something that is not there. `done` runs when all is in place, also
   * when the person stopped the command meanwhile. `marks` are the places that
   * may hold values from now on. They are kept first, or nothing is written.
   */
  async write(entries: Entry[] = [], writes: Write[] = [], removals: Removal[] = [], done = () => {}, marks: Omit<Answers[number], "approval">[] = []): Promise<void> {
    const before = this.entries;
    this.entries = [...before.map((e) => entries.find((n) => n.id === e.id) ?? e), ...entries.filter((n) => !before.some((e) => e.id === n.id))];
    let stopped = false;
    try {
      this.noClash();
      const last = this.tracking();
      const isSame = Buffer.from(last.data).toString("utf8") === this.read?.text || (!this.entries.length && !this.read);
      // Also when it stays the same: it tells whether another command changed the links meanwhile
      if (writes.length || removals.length || marks.length || !isSame) {
        ({ stopped } = await this.ws.root.alone(() => {
          // Under the lock, so `clearFilled` of another command cannot take them away in between
          if (marks.length) this.remember(marks.map((m) => ({ ...m, approval: { filled: true } })));
          this.ws.root.write(writes, removals, last);
        }));
        this.read = this.asRead();
      }
    } catch (error) {
      this.entries = before;
      throw error;
    }
    done();
    if (stopped) throw interrupted([...writes, ...removals].map((w) => w.path));
  }

  close(): void { this.api.connection.close(); }
}

type Answers = { id: string; targets: string[]; approval: Approval }[];
const isWithin = (path: string, folder: string) => pathKey(path).startsWith(pathKey(folder.replace(/[\\/]?$/, sep)));
const interrupted = (paths: string[]) => new Problem("stopped", line`Stopped. What was running is complete${paths.length ? `: ${paths.join(", ")}` : ""}.`);

export const orNull = (error: unknown): null => {
  if (isProblem(error, "not_found")) return null;
  throw error;
};

export function oldText(file: string, outcome: Moved["outcome"]): Line {
  const say: Record<Moved["outcome"], Line> = {
    same: line`${file}: linked in version 4, and it is the current version.`,
    push: line`${file}: linked in version 4, and changed here since then.`,
    place: line`${file}: a second place of an item that is linked already.`,
    pull: line`${file}: linked in version 4, and the server has a newer version. Get it with lynxp pull ${file}.`,
    choose: line`${file}: linked in version 4, and it differs from the server. Compare with lynxp diff ${file}. Then take the server's files with lynxp pull ${file} --replace, or keep yours with lynxp pull ${file} --keep.`,
    settle: line`${file}: ${file}.remote is a conflict of version 4 that is not settled. Bring both together in ${file}, delete ${file}.remote, and run the command again.`,
    missing: line`${file}: linked in version 4, and the file is gone. To have it again, run lynxp pull ${file}.`,
    gone: line`${file}: the server does not show its item to you. The file stays as it is.`,
    retired: line`${file}: came from a built-in template of version 4. Those are gone, and the file stays as it is.`,
    no_place: line`${file}: lies where no agent reads this kind of file, so it is no longer linked. It stays as it is.`,
    ignored: line`${file}: is not a path that version 5 uses. The entry is left out.`,
  };
  return say[outcome];
}

// ---- questions

/** What a person has to agree to before a command goes on, and how a command without a terminal says it. */
export class Question {
  readonly about: Line[] = [];
  private readonly without: Line[] = [];
  private firm = false;
  /** `without`: how a script says yes. `firm`: a general `--yes` does not count as one. */
  need(about: Line | Line[], without: Line, firm = false): void {
    this.about.push(...[about].flat());
    if (!this.without.includes(without)) this.without.push(without);
    this.firm ||= firm;
  }
  /** With `yes`, what it agreed to is told and not asked. `anyway` is told also when there is nothing to ask. */
  async settle(work: Work, ask: Line, context: Line[], yes = false, anyway: Line[] = []): Promise<void> {
    if (!this.without.length || (yes && !this.firm)) return [...anyway, ...this.about].forEach((text) => work.tell(text));
    const answer = await work.context.ui.ask(ask, [...context, ...this.about]);
    if (answer) return;
    if (answer === false) throw new Problem("declined", line`Nothing was changed.`);
    throw new Problem("needs_answer", [...context, ...this.about, line`Nobody is here to answer, so nothing was changed. ${this.without.join(" ")}`].join("\n") as Line);
  }
}

/** The files of an item for a person: size, execute bit and what was found in them. */
export function describe(kind: Kind, files: FileContent[]): { lines: Line[]; findings: Finding[] } {
  const { findings } = reviewOf(kind, files, { itemId: null, version: null });
  const FACTS: Record<string, string> = {
    script: "a script", executable: "can be executed", binary: "not text", hook: "sets a hook", mcp_command: "starts an MCP server", shell_line: "runs a shell line",
    hidden_character: "hidden characters", secret_like_text: "looks like a secret", secret_file_name: "a name that stands for passwords or keys",
    unclear_frontmatter: "a frontmatter that other programs may read in another way",
  };
  const lines = files.map((file) => {
    const facts = [...new Set(findings.filter((f) => f.path === file.path).map((f) => f.fact))].map((fact) => {
      const at = findings.filter((f) => f.path === file.path && f.fact === fact && f.line !== null).map((f) => f.line!);
      return `${FACTS[fact] ?? fact}${at.length ? ` (line ${at.slice(0, 5).join(", ")}${at.length > 5 ? " …" : ""})` : ""}`;
    });
    return line`    ${file.path}  ${sizeOf(file.data.length)}${facts.length ? `  ${facts.join(", ")}` : ""}`;
  });
  return { lines, findings };
}

export const titleOf = (item: Pick<Item, "name" | "kind">, version?: number): Line => line`${item.name} (${item.kind}${version === undefined ? "" : `, version ${version}`})`;
/** For a message. A question names every file, with `listed`. */
export const fileList = (files: string[]): Line => (files.length > 12 ? line`${listed(files.slice(0, 12))} and ${count(files.length - 12, "more", "more")}` : listed(files));
export const entriesOf = (files: FileContent[]) => manifestOf(files).files;

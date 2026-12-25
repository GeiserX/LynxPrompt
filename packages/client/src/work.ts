import { manifestOf, reviewOf, type FileContent, type Finding, type Kind } from "../../core/src";
import { Api, type Item, type Summary } from "./api";
import { sha256, untilWritten, type Removal, type Write } from "./files";
import { openSession, type Context, type Session } from "./login";
import { beforeAsking, moveOf, newIdOf, OLD_TRACKING, readOldTracking, type Moved, type OldEntry } from "./old";
import { Workspace } from "./places";
import { isProblem, Problem } from "./problem";
import type { Approval } from "./settings";
import { count, line, listed, sizeOf, type Line } from "./text";
import { compare, placeOf, readTracking, seen, trackingText, type Entry, type FileState } from "./tracking";

// What pull, push, status and diff share: one session, one folder, its links
// and the answers that the person gave before.

export type Where = { cwd: string; user?: boolean };
export type Copy = { target: string; files: FileContent[]; states: FileState[]; junk: string[] };
/** An entry of 4.x that has no link yet, with what became of it. */
export type Old = Moved & { entry: OldEntry; server: { item: Item; files: FileContent[] } | null; disk: Uint8Array | null };

export class Work {
  entries: Entry[] = [];
  private written: string | null = null;
  private constructor(readonly context: Context, readonly session: Session, readonly ws: Workspace) {}

  static async open(context: Context, where: Where, session?: Session): Promise<Work> {
    const ws = Workspace.open(where.cwd, where.user ?? false, context.settings.env);
    const work = new Work(context, session ?? (await openSession(context)), ws);
    const file = ws.root.read(ws.tracking);
    if (file) {
      work.written = sha256(file.data);
      work.entries = readTracking(Buffer.from(file.data).toString("utf8"), work.session.origin, ws.tracking).items;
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
  readAt(kind: Kind, target: string, paths: string[]): FileContent[] {
    return paths.flatMap((path) => {
      const file = this.ws.root.read(placeOf(kind, target, path));
      return file ? [{ ...file, path }] : [];
    });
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
  /** Recorded after the work is done. The next command asks again when it cannot be kept. */
  approve(ids: { id: string; targets: string[]; approval: Approval }[]): void {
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
      this.tell(line`${error.line} The files are in place, but your answers are not remembered.`);
    }
  }

  // ---- writing

  /** Writes files, and the tracking file last. */
  async write(writes: Write[], removals: Removal[] = []): Promise<void> {
    const text = Buffer.from(trackingText(this.session.origin, this.entries));
    const changed = sha256(text) !== this.written && (this.entries.length > 0 || this.written !== null);
    if (!writes.length && !removals.length && !changed) return;
    const last = changed ? { path: this.ws.tracking, data: text, executable: false, before: this.written } : undefined;
    const { stopped } = await untilWritten(() => this.ws.root.write(writes, removals, last));
    if (changed) this.written = sha256(text);
    if (stopped) throw new Problem("stopped", line`Stopped. The update that was running is complete: ${listed([...writes, ...removals].map((w) => w.path))}.`);
  }

  close(): void { this.api.connection.close(); }
}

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
  /** `without`: how a script says yes. */
  need(about: Line | Line[], without: Line): void {
    this.about.push(...[about].flat());
    if (!this.without.includes(without)) this.without.push(without);
  }
  async settle(work: Work, ask: Line, context: Line[]): Promise<void> {
    if (!this.without.length) return;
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
    hidden_character: "hidden characters", secret_like_text: "looks like a secret",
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
export const fileList = (files: string[]): Line => (files.length > 12 ? line`${listed(files.slice(0, 12))} and ${count(files.length - 12, "more", "more")}` : listed(files));
export const entriesOf = (files: FileContent[]) => manifestOf(files).files;

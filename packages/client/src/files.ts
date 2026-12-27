import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { isJunk, LIMITS, pathKey, type FileContent } from "../../core/src";
import { nextTry, patience, tryLock, type Lock } from "./lock";
import { Problem } from "./problem";
import { renamed } from "./settings";
import { count, line, listed, type Line } from "./text";

// Reads and writes below one folder: a project, the home folder or %APPDATA%.
// Nothing here follows a link, and nothing writes into a file that exists.

export const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown";
const TEMPORARY = /(^|\/)\.lynxp-[0-9a-f]{16}\.tmp$/;
/** Said about files in the way. Nobody knows who made them: only the run that made such a file may remove it. */
export const leftBehind = (paths: string[]): Line => {
  const own = paths.filter((p) => TEMPORARY.test(p));
  return own.length ? line` ${listed(own)} ${own.length === 1 ? "looks like a temporary file" : "look like temporary files"} of this client. Look at ${own.length === 1 ? "it before you delete it" : "them before you delete them"}.` : line``;
};

/** What the plan saw at a place: the bytes and the execute bit. */
export type Before = { sha256: string; executable: boolean };
/** A file that has to be there after the write. `from` is the name that the file, or the folder that it goes to, has now, when that differs in capitals only. */
export type Write = { path: string; data: Uint8Array; executable: boolean; before: Before | null; from?: string };
export type Removal = { path: string; before: Before };
export const beforeOf = (file: FileContent | null): Before | null => file && { sha256: sha256(file.data), executable: file.executable };
const isSame = (a: Before | null, b: Before | null) => a?.sha256 === b?.sha256 && a?.executable === b?.executable;
const isBelow = (path: string, folder: string) => pathKey(path).startsWith(`${pathKey(folder)}/`);

const realFolder = (folder: string): string => {
  try {
    const real = fs.realpathSync.native(folder);
    if (fs.statSync(real).isDirectory()) return real;
  } catch { /* Said below */ }
  throw new Problem("no_folder", line`${folder} is not a folder.`);
};

/** `""` for a project, `~/` and `%APPDATA%/` for the folders of a person, each with its real place. */
export class Root {
  /** Files of this run that wait for their name. */
  private readonly staged = new Set<string>();
  private constructor(readonly bases: ReadonlyMap<string, string>) {}

  /** The folder itself may be a link: the person chose it. Everything below may not. */
  static project(folder: string): Root { return new Root(new Map([["", realFolder(folder)]])); }
  static user(home: string, appData?: string): Root {
    const bases = new Map([["~/", realFolder(home)]]);
    if (appData && fs.existsSync(appData)) bases.set("%APPDATA%/", realFolder(appData));
    return new Root(bases);
  }

  private split(path: string): { prefix: string; base: string; inside: string } {
    const prefix = /^(~|%APPDATA%)\//.exec(path)?.[0] ?? "";
    const base = this.bases.get(prefix);
    const inside = path.slice(prefix.length);
    // `join` would take a dot segment as a way out
    if (base === undefined || inside.split(sep === "/" ? "/" : /[\\/]/).some((part) => ["", ".", ".."].includes(part))) throw new Problem("no_place", line`${path} is not a place in this folder.`);
    return { prefix, base, inside };
  }
  /** The project, or the home folder. */
  get folder(): string { return [...this.bases.values()][0]; }
  at(path: string): string {
    const { base, inside } = this.split(path);
    return join(base, ...inside.split("/"));
  }

  /** What lies there itself, without following a link. Undefined when nothing does. */
  private stat(path: string): fs.Stats | undefined {
    try {
      return fs.lstatSync(this.at(path), { throwIfNoEntry: false });
    } catch (error) {
      throw new Problem("not_readable", line`${path} cannot be read (${codeOf(error)}).`);
    }
  }

  /** How far the folders of a path exist. A link, a junction or a file in the way is refused, and so is a second name of another folder. */
  private folders(path: string): { all: string[]; there: number; file?: string } {
    const { prefix, base, inside } = this.split(path);
    const all = inside.split("/").slice(0, -1).map((_, i, parts) => prefix + parts.slice(0, i + 1).join("/"));
    for (const [i, folder] of all.entries()) {
      const stat = this.stat(folder);
      if (!stat) return { all, there: i };
      if (stat.isSymbolicLink()) throw new Problem("link_refused", line`${folder} is a link. This client does not follow links below ${base}.`);
      if (!stat.isDirectory()) return { all, there: i, file: folder };
      const real = this.real(folder);
      if (pathKey(real) !== pathKey(folder)) throw new Problem("link_refused", line`${folder} is another name of ${real}. Use that one.`);
    }
    return { all, there: all.length };
  }

  private real(path: string): string {
    const { prefix, base } = this.split(path);
    return prefix + relative(base, fs.realpathSync.native(this.at(path))).split(sep).join("/");
  }
  /** The path as the disk spells it, as far as it exists. On some disks `Log.txt` opens `log.txt`. `parts` leaves the ones before the last few as they are. */
  spelled(path: string, parts = Infinity): string {
    const { prefix, inside } = this.split(path);
    const names = inside.split("/");
    for (let i = 0; i < names.length; i++) {
      const here = prefix + names.slice(0, i + 1).join("/");
      const stat = this.stat(here);
      if (!stat || stat.isSymbolicLink()) break;
      const name = this.real(here).split("/").at(-1)!;
      if (i >= names.length - parts && pathKey(name) === pathKey(names[i])) names[i] = name;
      if (!stat.isDirectory()) break;
    }
    return prefix + names.join("/");
  }
  /** Every spelling of the path among the entries in the folders, so every disk gives the same answer. Two only on a disk where capitals make a difference. */
  entries(path: string): string[] {
    const { prefix, inside } = this.split(path);
    let found = [prefix];
    for (const name of inside.split("/")) found = found.flatMap((at) => {
      const { file, all, there } = this.folders(`${at}x`);
      if (file !== undefined || there < all.length) return [];
      let names: string[];
      try {
        names = fs.readdirSync(dirname(this.at(`${at}x`)));
      } catch (error) {
        throw new Problem("not_readable", line`${at || "The folder"} cannot be read (${codeOf(error)}).`);
      }
      return names.filter((n) => pathKey(n) === pathKey(name)).sort().map((n) => `${at}${n}/`);
    });
    return found.map((at) => at.slice(0, -1));
  }
  /** So one folder has one name in a tracking file. The last name stays as it was given. */
  withRealFolders(path: string): string {
    const at = path.lastIndexOf("/");
    return at < 0 || this.bases.has(path.slice(0, at + 1)) ? path : `${this.spelled(path.slice(0, at))}${path.slice(at)}`;
  }

  /** What lies at a place. `inTheWay` names the files that have to go before a file can lie there: one that stands where a folder has to be, or all below a folder. */
  look(path: string): { file: FileContent | null; inTheWay: string[] } {
    const { file } = this.folders(path);
    if (file !== undefined) return { file: null, inTheWay: [file] };
    if (this.isFolder(path)) return { file: null, inTheWay: this.below(path) };
    return { file: this.read(path), inTheWay: [] };
  }
  /** Every entry below a folder that is no folder itself, also the ones that `list` leaves out. */
  private below(folder: string): string[] {
    return fs.readdirSync(this.at(folder), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? this.below(`${folder}/${e.name}`) : [`${folder}/${e.name}`]));
  }

  /** The file, or null when there is none. */
  read(path: string): FileContent | null {
    const { all, there, file } = this.folders(path);
    if (file !== undefined) throw new Problem("in_the_way", line`${file} is a file, and ${path} needs a folder there.`);
    if (there < all.length) return null;
    const at = this.at(path);
    let fd: number;
    const before = this.stat(path);
    if (!before) return null;
    if (before.isSymbolicLink()) throw new Problem("link_refused", line`${path} is a link. This client reads and writes only plain files.`);
    if (!before.isFile()) throw new Problem("in_the_way", line`${path} is not a file.`);
    if (before.nlink > 1) throw new Problem("link_refused", line`${path} has a second hard link, so a change would reach another file too. Make a plain copy of it first.`);
    try {
      fd = fs.openSync(at, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      throw new Problem("not_readable", line`${path} cannot be read (${codeOf(error)}).`);
    }
    try {
      const stat = fs.fstatSync(fd);
      if (stat.ino !== before.ino || stat.dev !== before.dev || !stat.isFile()) throw new Problem("changed_meanwhile", line`${path} changed while it was read. Try again.`);
      if (stat.size > LIMITS.unpackedBytesPerVersion) throw new Problem("limit_exceeded", line`${path} is larger than ${LIMITS.unpackedBytesPerVersion} bytes.`, { limit: "unpackedBytesPerVersion", max: LIMITS.unpackedBytesPerVersion, actual: stat.size });
      return { path, data: fs.readFileSync(fd), executable: process.platform !== "win32" && (stat.mode & 0o100) !== 0 };
    } finally {
      fs.closeSync(fd);
    }
  }

  exists(path: string): boolean {
    const { all, there } = this.folders(path);
    return there === all.length && this.stat(path) !== undefined;
  }
  isFolder(path: string): boolean {
    return this.bases.has(path) || (this.exists(path) && this.stat(path)!.isDirectory());
  }

  /** Every file below a folder, relative to it. Links are refused. Junk and what a killed command left there are named and left out. */
  list(folder: string): { files: string[]; folders: string[]; junk: string[] } {
    const files: string[] = [];
    const folders: string[] = [];
    const junk: string[] = [];
    const walk = (inside: string) => {
      const at = inside ? `${folder}/${inside}` : folder;
      this.folders(`${at}/x`);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(this.at(at), { withFileTypes: true });
      } catch (error) {
        throw new Problem("not_readable", line`${at} cannot be read (${codeOf(error)}).`);
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const path = inside ? `${inside}/${entry.name}` : entry.name;
        if (isJunk(entry.name) || TEMPORARY.test(entry.name)) junk.push(path);
        else if (entry.isSymbolicLink()) throw new Problem("link_refused", line`${folder}/${path} is a link. This client does not follow links. Replace it with a plain file, or remove it.`);
        else if (entry.isDirectory()) folders.push(path), walk(path);
        else if (entry.isFile()) files.push(path);
        else throw new Problem("in_the_way", line`${folder}/${path} is not a plain file.`);
        if (files.length > LIMITS.filesPerVersion) throw new Problem("limit_exceeded", line`${folder} holds more than ${LIMITS.filesPerVersion} files. Move out what does not belong to it.`, { limit: "filesPerVersion", max: LIMITS.filesPerVersion, actual: files.length });
      }
    };
    walk("");
    return { files, folders, junk };
  }

  /** Files in a folder, or beside a file, that are named like one that waits for its name. The ones of this run do not count. */
  leftAt(place: string): string[] {
    const own = (path: string) => this.staged.has(this.at(path));
    if (this.isFolder(place)) return this.list(place).junk.map((path) => `${place}/${path}`).filter((path) => TEMPORARY.test(path) && !own(path));
    const { all, there } = this.folders(place);
    const beside = place.slice(0, place.lastIndexOf("/") + 1);
    return there < all.length ? [] : fs.readdirSync(dirname(this.at(place))).map((name) => beside + name).filter((path) => TEMPORARY.test(path) && !own(path));
  }

  /**
   * Runs `work`, which never waits, while no other command writes here. A
   * second command waits for some seconds. The lock is never held while
   * someone is asked or a server answers.
   */
  async alone(work: () => void): Promise<{ stopped: boolean }> {
    const place = `${[...this.bases.keys()][0]}.lynxprompt`;
    const { there } = this.folders(`${place}/x`);
    const folder = this.at(place);
    const lock = await this.locked(folder);
    try {
      return await untilWritten(work);
    } finally {
      lock.release();
      // It was made for the lock only, when nothing was written into it
      if (there === 0) try { fs.rmdirSync(folder); } catch { /* It is in use */ }
    }
  }
  private async locked(folder: string): Promise<Lock> {
    for (const isEnough = patience(); ; ) {
      try {
        fs.mkdirSync(folder, { recursive: true });
        const lock = tryLock(folder);
        if (!("text" in lock)) return lock;
        if (isEnough()) throw new Problem("busy", line`Another command is writing in ${this.folder} right now. No file was changed. Try again in a moment. ${lock.text}`);
      } catch (error) {
        if (error instanceof Problem) throw error;
        // The other command removed the folder that it had made
        if (codeOf(error) !== "ENOENT" || isEnough()) throw new Problem("not_written", line`${this.why(error)} No file was changed.`);
      }
      await new Promise((r) => setTimeout(r, nextTry()));
    }
  }

  /**
   * Puts all files in place, or none when anything speaks against it before
   * the first change. It runs without a pause, so Ctrl-C waits for its end.
   * After a failure in the middle every file is whole, the old or the new one,
   * and the same command can finish. `last` makes the tracking file: it changes
   * when everything else is done, and says what lies here then. `first` is the
   * same file as it has to be before any other one is written, also before one
   * that waits for its name: what is in there may be a value.
   */
  write(writes: Write[], removals: Removal[] = [], last?: () => Write, first?: Write): void {
    const made: string[] = [];
    const done = new Set<string>();
    // By the names on the disk: where capitals make a difference, `docs/a` stays when `Docs/a` goes
    const goes = new Set(removals.map((r) => this.spelled(r.path)));
    const folderFor = (path: string) => {
      const { all, there } = this.folders(path);
      for (const folder of all.slice(there)) {
        fs.mkdirSync(this.at(folder));
        made.push(folder);
      }
      this.folders(path);
    };
    try {
      const free = ({ path }: Write) => {
        const stays = this.look(path).inTheWay.filter((p) => !goes.has(this.spelled(p)));
        if (stays.length) throw new Problem("in_the_way", line`${listed(stays)} ${stays.length === 1 ? "is" : "are"} in the way of ${path}.${leftBehind(stays)}`);
      };
      const stage = (write: Write) => {
        free(write);
        // A file that has to go first still stands where the folder has to be, so this one waits beside it
        const { file } = this.folders(write.path);
        if (file === undefined) folderFor(write.path);
        const there = file === undefined ? fs.lstatSync(this.at(write.path), { throwIfNoEntry: false }) : undefined;
        const old = there?.isFile() ? there : undefined;
        const at = join(dirname(this.at(file ?? write.path)), `.lynxp-${randomBytes(8).toString("hex")}.tmp`);
        const fd = fs.openSync(at, "wx", 0o600);
        this.staged.add(at);
        try {
          fs.writeFileSync(fd, write.data);
          const mode = old ? old.mode & 0o777 : 0o666 & ~process.umask();
          fs.fsyncSync(fd);
          if (process.platform !== "win32") fs.fchmodSync(fd, write.executable ? mode | ((mode & 0o444) >> 2) | 0o100 : mode & ~0o111);
        } finally {
          fs.closeSync(fd);
        }
        return { at, write };
      };
      const [start, end] = [first && stage(first), last && stage(last())];
      writes.forEach(free);
      const same = ({ path, before }: Write | Removal) => {
        if (!isSame(beforeOf(this.look(path).file), before)) throw new Problem("changed_meanwhile", line`${path} changed while this command ran. Nothing was written there. Run the command again.`);
      };
      [...writes, ...[start ?? end].flatMap((s) => s?.write ?? []), ...removals].forEach(same);
      // Once more for each one, because editors know nothing of the lock
      const put = ({ at, write }: ReturnType<typeof stage>) => {
        same(write);
        if (write.from !== undefined) this.respell(write.from, write.path, () => done.add(write.path));
        folderFor(write.path);
        renamed(at, this.at(write.path));
        done.add(write.path);
      };
      const remove = (removal: Removal) => {
        same(removal);
        fs.unlinkSync(this.at(removal.path));
        done.add(removal.path);
        this.removeEmpty(removal.path);
      };
      if (start) put(start);
      const files = writes.map(stage);
      // Where a file becomes a folder, or a folder a file, the old one goes first
      const early = removals.filter((r) => writes.some((w) => isBelow(w.path, r.path) || isBelow(r.path, w.path)));
      early.forEach(remove);
      for (const { path } of writes) if (this.isFolder(path)) this.clear(path);
      files.forEach(put);
      removals.filter((r) => !early.includes(r)).forEach(remove);
      const now = last?.();
      if (now) put(Buffer.from(now.data).equals(end!.write.data) ? end! : stage(now));
    } catch (error) {
      const why: Line = error instanceof Problem ? error.line : this.why(error);
      const after: Line = done.size ? line`${count(done.size, "file was", "files were")} changed already: ${listed([...done])}. Every other file is as it was. Run the same command again to finish.` : line`No file was changed.`;
      throw new Problem(error instanceof Problem ? error.code : "not_written", line`${why} ${after}`, { done: [...done] });
    } finally {
      for (const at of this.staged) fs.rmSync(at, { force: true });
      this.staged.clear();
      for (const folder of made.reverse()) try { fs.rmdirSync(this.at(folder)); } catch { /* Someone uses it already */ }
    }
  }

  private why(error: unknown): Line {
    const { path } = error as NodeJS.ErrnoException;
    const where = path ? dirname(path) : this.folder;
    const code = codeOf(error);
    if (["EACCES", "EPERM", "EROFS"].includes(code)) return line`${where} cannot be written (${code}). Check who owns the folder, or whether another program has the file open.`;
    if (code === "ENOSPC" || code === "EDQUOT") return line`The disk is full (${code}).`;
    if (code === "ENAMETOOLONG") return line`A path below ${where} is too long for this disk.`;
    return line`Writing in ${where} failed (${code}).`;
  }

  /** Gives a file, or the folder that it lies in, the same name with other capitals. The disk keeps the old one when a file is only replaced. */
  private respell(from: string, to: string, changed: () => void): void {
    const [a, b] = [from.split("/"), to.split("/")];
    b.forEach((part, i) => {
      if (a[i] === part) return;
      renamed(this.at([...b.slice(0, i), a[i]].join("/")), this.at(b.slice(0, i + 1).join("/")));
      changed();
    });
  }
  /** Removes a folder that holds only empty folders. A file that turned up meanwhile stops it. */
  private clear(folder: string): void {
    for (const e of fs.readdirSync(this.at(folder), { withFileTypes: true })) if (e.isDirectory()) this.clear(`${folder}/${e.name}`);
    fs.rmdirSync(this.at(folder));
  }

  /** The folders that a removal leaves empty. */
  private removeEmpty(path: string): void {
    const { prefix, inside } = this.split(path);
    for (let folder = dirname(inside); folder !== "."; folder = dirname(folder)) {
      try {
        fs.rmdirSync(this.at(prefix + folder));
      } catch {
        return;
      }
    }
  }
}

/**
 * Runs the part of a command that writes. A signal that arrives meanwhile is
 * told after the last file, so nobody is left with half of an update.
 */
export async function untilWritten(work: () => void): Promise<{ stopped: boolean }> {
  let stopped = false;
  const note = () => { stopped = true; };
  const signals = ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? [] : ["SIGHUP"])] as NodeJS.Signals[];
  signals.forEach((s) => process.on(s, note));
  try {
    work();
    // Signals are delivered between two turns of the event loop
    await new Promise((r) => setTimeout(r, 5));
    return { stopped };
  } finally {
    signals.forEach((s) => process.off(s, note));
  }
}

import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { isJunk, LIMITS, pathKey, type FileContent } from "../../core/src";
import { nextTry, PATIENCE_MS, tryLock, type Lock } from "./lock";
import { Problem } from "./problem";
import { renamed } from "./settings";
import { count, line, listed, type Line } from "./text";

// Reads and writes below one folder: a project, the home folder or %APPDATA%.
// Nothing here follows a link, and nothing writes into a file that exists.

export const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown";
const TEMPORARY = /^\.lynxp-[0-9a-f]{16}\.tmp$/;

/** What the plan saw at a place: the bytes and the execute bit. */
export type Before = { sha256: string; executable: boolean };
/** A file that has to be there after the write. `from` is the name that the file has now, when that differs in capitals only. */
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
  private lock: Lock | null = null;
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

  /** How far the folders of a path exist. A link, a junction or a file in the way is refused, and so is a second name of another folder. */
  private folders(path: string): { all: string[]; there: number; file?: string } {
    const { prefix, base, inside } = this.split(path);
    const all = inside.split("/").slice(0, -1).map((_, i, parts) => prefix + parts.slice(0, i + 1).join("/"));
    for (const [i, folder] of all.entries()) {
      const stat = fs.lstatSync(this.at(folder), { throwIfNoEntry: false });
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
  /** The path with the last `parts` as the disk spells them. On some disks `Log.txt` opens `log.txt`. */
  spelled(path: string, parts: number): string {
    const [asked, real] = [path.split("/"), this.real(path).split("/")];
    return [...asked.slice(0, -parts), ...real.slice(-parts)].join("/");
  }

  /** The path with every folder on the way as the disk spells it, so one folder has one name in a tracking file. */
  withRealFolders(path: string): string {
    const { prefix, inside } = this.split(path);
    const parts = inside.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const folder = prefix + parts.slice(0, i + 1).join("/");
      if (!fs.lstatSync(this.at(folder), { throwIfNoEntry: false })?.isDirectory()) break;
      const name = this.real(folder).split("/").at(-1)!;
      if (pathKey(name) === pathKey(parts[i])) parts[i] = name;
    }
    return prefix + parts.join("/");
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
    return fs.readdirSync(this.at(folder), { withFileTypes: true }).filter((e) => !TEMPORARY.test(e.name))
      .flatMap((e) => (e.isDirectory() ? this.below(`${folder}/${e.name}`) : [`${folder}/${e.name}`]));
  }

  /** The file, or null when there is none. */
  read(path: string): FileContent | null {
    const { all, there, file } = this.folders(path);
    if (file !== undefined) throw new Problem("in_the_way", line`${file} is a file, and ${path} needs a folder there.`);
    if (there < all.length) return null;
    const at = this.at(path);
    let fd: number;
    const before = fs.lstatSync(at, { throwIfNoEntry: false });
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
      if (stat.size > LIMITS.unpackedBytesPerVersion) throw new Problem("limit_exceeded", line`${path} is larger than ${LIMITS.unpackedBytesPerVersion} bytes.`);
      return { path, data: fs.readFileSync(fd), executable: process.platform !== "win32" && (stat.mode & 0o100) !== 0 };
    } finally {
      fs.closeSync(fd);
    }
  }

  exists(path: string): boolean {
    const { all, there } = this.folders(path);
    return there === all.length && fs.lstatSync(this.at(path), { throwIfNoEntry: false }) !== undefined;
  }
  isFolder(path: string): boolean {
    return this.bases.has(path) || (this.exists(path) && fs.lstatSync(this.at(path)).isDirectory());
  }

  /** Every file below a folder, relative to it. Links are refused, junk is named and left out. */
  list(folder: string): { files: string[]; junk: string[] } {
    const files: string[] = [];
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
        if (TEMPORARY.test(entry.name)) continue;
        if (isJunk(entry.name)) junk.push(path);
        else if (entry.isSymbolicLink()) throw new Problem("link_refused", line`${folder}/${path} is a link. This client does not follow links. Replace it with a plain file, or remove it.`);
        else if (entry.isDirectory()) walk(path);
        else if (entry.isFile()) files.push(path);
        else throw new Problem("in_the_way", line`${folder}/${path} is not a plain file.`);
        if (files.length > LIMITS.filesPerVersion) throw new Problem("limit_exceeded", line`${folder} holds more than ${LIMITS.filesPerVersion} files. Move out what does not belong to it.`);
      }
    };
    walk("");
    return { files, junk };
  }

  /**
   * `write`, with nobody else writing here from its last check to its end. A
   * second command waits for some seconds. The lock is never held while someone
   * is asked or a server answers.
   */
  async update(writes: Write[], removals: Removal[] = [], last?: Write): Promise<{ stopped: boolean }> {
    const place = `${[...this.bases.keys()][0]}.lynxprompt`;
    const { there } = this.folders(`${place}/x`);
    const folder = this.at(place);
    const lock = await this.locked(folder);
    this.lock = lock;
    try {
      return await untilWritten(() => this.write(writes, removals, last));
    } finally {
      this.lock = null;
      lock.release();
      // It was made for the lock only, when nothing was written into it
      if (there === 0) try { fs.rmdirSync(folder); } catch { /* It is in use */ }
    }
  }
  private async locked(folder: string): Promise<Lock> {
    for (const end = Date.now() + PATIENCE_MS; ; ) {
      try {
        fs.mkdirSync(folder, { recursive: true });
        const lock = tryLock(folder);
        if (!("by" in lock)) return lock;
        if (Date.now() > end) throw new Problem("busy", line`Another command writes in ${this.folder} right now. Nothing was changed. Try again in a moment. When no other command runs, delete ${lock.by}.`);
      } catch (error) {
        if (error instanceof Problem) throw error;
        // The other command removed the folder that it had made
        if (codeOf(error) !== "ENOENT" || Date.now() > end) throw new Problem("not_written", line`${this.why(error)} Nothing was changed.`);
      }
      await new Promise((r) => setTimeout(r, nextTry()));
    }
  }

  /**
   * Puts all files in place, or none when anything speaks against it before
   * the first change. It runs without a pause, so Ctrl-C waits for its end.
   * After a failure in the middle every file is whole, the old or the new one,
   * and the same command can finish. `last` is the tracking file: it changes
   * when everything else is done.
   */
  write(writes: Write[], removals: Removal[] = [], last?: Write): void {
    const made: string[] = [];
    const staged: { at: string; write: Write }[] = [];
    const done: string[] = [];
    const goes = new Set(removals.map((r) => pathKey(r.path)));
    const folderFor = (path: string) => {
      const { all, there } = this.folders(path);
      for (const folder of all.slice(there)) {
        fs.mkdirSync(this.at(folder));
        made.push(folder);
      }
      this.folders(path);
    };
    try {
      for (const write of last ? [...writes, last] : writes) {
        const { inTheWay } = this.look(write.path);
        const stays = inTheWay.filter((path) => !goes.has(pathKey(path)));
        if (stays.length) throw new Problem("in_the_way", line`${listed(stays)} ${stays.length === 1 ? "is" : "are"} in the way of ${write.path}.`);
        // A file that has to go first still stands where the folder has to be, so this one waits beside it
        const { file } = this.folders(write.path);
        if (file === undefined) folderFor(write.path);
        const there = file === undefined ? fs.lstatSync(this.at(write.path), { throwIfNoEntry: false }) : undefined;
        const old = there?.isFile() ? there : undefined;
        const at = join(dirname(this.at(file ?? write.path)), `.lynxp-${randomBytes(8).toString("hex")}.tmp`);
        const fd = fs.openSync(at, "wx", 0o600);
        staged.push({ at, write });
        try {
          fs.writeFileSync(fd, write.data);
          const mode = old ? old.mode & 0o777 : 0o666 & ~process.umask();
          fs.fsyncSync(fd);
          if (process.platform !== "win32") fs.fchmodSync(fd, write.executable ? mode | ((mode & 0o444) >> 2) | 0o100 : mode & ~0o111);
        } finally {
          fs.closeSync(fd);
        }
      }
      for (const { path, before } of [...staged.map((s) => s.write), ...removals]) {
        if (!isSame(beforeOf(this.look(path).file), before)) throw new Problem("changed_meanwhile", line`${path} changed while this command ran. Nothing was written there. Run the command again.`);
      }
      const alone = () => {
        if (this.lock && !this.lock.held()) throw new Problem("busy", line`Another command took over in ${this.folder}, because this one stood still for too long.`);
      };
      const put = ({ at, write }: (typeof staged)[number]) => {
        alone();
        if (write.from !== undefined) this.respell(write.from, write.path);
        else folderFor(write.path);
        renamed(at, this.at(write.path));
        done.push(write.path);
      };
      const remove = ({ path }: Removal) => {
        alone();
        fs.unlinkSync(this.at(path));
        done.push(path);
        this.removeEmpty(path);
      };
      // Where a file becomes a folder, or a folder a file, the old one goes first
      const first = removals.filter((r) => writes.some((w) => isBelow(w.path, r.path) || isBelow(r.path, w.path)));
      first.forEach(remove);
      for (const { path } of writes) if (this.isFolder(path)) this.clear(path);
      staged.filter((s) => s.write !== last).forEach(put);
      removals.filter((r) => !first.includes(r)).forEach(remove);
      staged.filter((s) => s.write === last).forEach(put);
    } catch (error) {
      const why: Line = error instanceof Problem ? error.line : this.why(error);
      const after: Line = done.length ? line`${count(done.length, "file is", "files are")} in place already: ${listed(done)}. Every other file is as it was. Run the same command again to finish.` : line`Nothing was changed.`;
      throw new Problem(error instanceof Problem ? error.code : "not_written", line`${why} ${after}`, { done });
    } finally {
      for (const { at } of staged) fs.rmSync(at, { force: true });
      if (!done.length) for (const folder of made.reverse()) try { fs.rmdirSync(this.at(folder)); } catch { /* Someone uses it already */ }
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
  private respell(from: string, to: string): void {
    const [a, b] = [from.split("/"), to.split("/")];
    b.forEach((part, i) => {
      if (a[i] !== part) renamed(this.at([...b.slice(0, i), a[i]].join("/")), this.at(b.slice(0, i + 1).join("/")));
    });
  }
  /** Removes a folder that holds no file any more, but maybe folders, or what a command that was killed left there. */
  private clear(folder: string): void {
    for (const e of fs.readdirSync(this.at(folder), { withFileTypes: true })) {
      if (e.isDirectory()) this.clear(`${folder}/${e.name}`);
      else if (TEMPORARY.test(e.name)) fs.unlinkSync(this.at(`${folder}/${e.name}`));
    }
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

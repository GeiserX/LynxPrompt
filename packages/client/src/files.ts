import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { isJunk, LIMITS, pathKey, type FileContent } from "../../core/src";
import { Problem } from "./problem";
import { renamed } from "./settings";
import { count, line, listed, type Line } from "./text";

// Reads and writes below one folder: a project, the home folder or %APPDATA%.
// Nothing here follows a link, and nothing writes into a file that exists.

export const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown";
const TEMPORARY = /^\.lynxp-[0-9a-f]{16}\.tmp$/;

/** A file that has to be there after the write. `before` is the digest of what the plan saw there, null for nothing. */
export type Write = { path: string; data: Uint8Array; executable: boolean; before: string | null };
export type Removal = { path: string; before: string };

const realFolder = (folder: string): string => {
  try {
    const real = fs.realpathSync.native(folder);
    if (fs.statSync(real).isDirectory()) return real;
  } catch { /* Said below */ }
  throw new Problem("no_folder", line`${folder} is not a folder.`);
};

/** `""` for a project, `~/` and `%APPDATA%/` for the folders of a person, each with its real place. */
export class Root {
  private constructor(private readonly bases: Map<string, string>) {}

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
    if (base === undefined) throw new Problem("no_place", line`${path} is not a place in this folder.`);
    return { prefix, base, inside: path.slice(prefix.length) };
  }
  /** The project, or the home folder. */
  get folder(): string { return [...this.bases.values()][0]; }
  at(path: string): string {
    const { base, inside } = this.split(path);
    return join(base, ...inside.split("/"));
  }

  /** How far the folders of a path exist. A link, a junction or a file in the way is refused, and so is a second name of another folder. */
  private folders(path: string): { all: string[]; there: number } {
    const { prefix, base, inside } = this.split(path);
    const all = inside.split("/").slice(0, -1).map((_, i, parts) => prefix + parts.slice(0, i + 1).join("/"));
    for (const [i, folder] of all.entries()) {
      const stat = fs.lstatSync(this.at(folder), { throwIfNoEntry: false });
      if (!stat) return { all, there: i };
      if (stat.isSymbolicLink()) throw new Problem("link_refused", line`${folder} is a link. This client does not follow links below ${base}.`);
      if (!stat.isDirectory()) throw new Problem("in_the_way", line`${folder} is a file, and ${path} needs a folder there.`);
      const real = prefix + relative(base, fs.realpathSync.native(this.at(folder))).split(sep).join("/");
      if (pathKey(real) !== pathKey(folder)) throw new Problem("link_refused", line`${folder} is another name of ${real}. Use that one.`);
    }
    return { all, there: all.length };
  }

  /** The file, or null when there is none. */
  read(path: string): FileContent | null {
    const { all, there } = this.folders(path);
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
   * Puts all files in place, or none when anything speaks against it before
   * the first rename. It runs without a pause, so Ctrl-C waits for its end.
   * After a failure in the middle every file is whole, the old or the new one.
   * `last` is the tracking file: it changes when everything else is done.
   */
  write(writes: Write[], removals: Removal[] = [], last?: Write): void {
    const made: string[] = [];
    const staged: { at: string; write: Write }[] = [];
    const done: string[] = [];
    try {
      for (const write of last ? [...writes, last] : writes) {
        const { all, there } = this.folders(write.path);
        for (const folder of all.slice(there)) {
          fs.mkdirSync(this.at(folder));
          made.push(folder);
        }
        this.folders(write.path);
        const old = fs.lstatSync(this.at(write.path), { throwIfNoEntry: false });
        const at = join(dirname(this.at(write.path)), `.lynxp-${randomBytes(8).toString("hex")}.tmp`);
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
        const now = this.read(path);
        if ((now && sha256(now.data)) !== before) throw new Problem("changed_meanwhile", line`${path} changed while this command ran. Nothing was written there. Run the command again.`);
      }
      const put = ({ at, write }: (typeof staged)[number]) => {
        renamed(at, this.at(write.path));
        done.push(write.path);
      };
      staged.filter((s) => s.write !== last).forEach(put);
      for (const { path } of removals) {
        fs.unlinkSync(this.at(path));
        done.push(path);
        this.removeEmpty(path);
      }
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
export async function untilWritten<T>(work: () => T): Promise<{ value: T; stopped: boolean }> {
  let stopped = false;
  const note = () => { stopped = true; };
  const signals = ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? [] : ["SIGHUP"])] as NodeJS.Signals[];
  signals.forEach((s) => process.on(s, note));
  try {
    const value = work();
    // Signals are delivered between two turns of the event loop
    await new Promise((r) => setTimeout(r, 5));
    return { value, stopped };
  } finally {
    signals.forEach((s) => process.off(s, note));
  }
}

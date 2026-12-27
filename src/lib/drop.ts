import { asText } from "../../packages/core/src/kinds";
import { isJunk, type FileContent } from "../../packages/core/src/paths";
import { Refused } from "../../packages/core/src/refused";
import { checkDepth, MOST_ENTRIES, openZip, room, take } from "./zip";

/** What came in, and the names of what was not even read. */
export type Dropped = { files: FileContent[]; skipped: string[] };
/** `chosen` are the files that the person took themselves, not with a folder or a zip around them. `zipped` came in a zip. */
export type Drop = Dropped & { chosen: string[]; zipped: string[] };

/** One file with the path that it has in the drop. */
type Loose = { path: string; file: File };

/** Folders that are large and never part of an item. They are named, not opened. */
const closed = (path: string) => isJunk(path) || path.split("/").includes("node_modules");
export const isZip = (name: string) => /\.(zip|skill)$/i.test(name);

/** Everything that a walk through folders looks at, also what it leaves out. */
const MOST_VISITS = 2 * MOST_ENTRIES;

/** A browser does not say which files are executable. */
const isScript = (data: Uint8Array) => data[0] === 0x23 && data[1] === 0x21 && asText(data) !== null;

async function read(loose: Loose[], skipped: string[]): Promise<Drop> {
  // Before anything is read into memory
  take(room(), loose.length, loose.reduce((sum, { file }) => sum + file.size, 0));
  const left = room();
  const files: FileContent[] = [];
  const chosen: string[] = [];
  const zipped: string[] = [];
  for (const { path, file } of loose) {
    checkDepth(path);
    const zip = !path.includes("/") && isZip(path);
    if (!zip) take(left, 1, file.size);
    const data = new Uint8Array(await file.arrayBuffer());
    if (zip) {
      // Several things at once: each zip becomes a folder with its name
      const folder = loose.length > 1 ? `${path.replace(/\.\w+$/, "")}/` : "";
      const inside = (await openZip(data, left)).map((f) => ({ ...f, path: folder + f.path }));
      files.push(...inside);
      zipped.push(...inside.map((f) => f.path));
    } else {
      files.push({ path, data, executable: isScript(data) });
      if (!path.includes("/")) chosen.push(path);
    }
  }
  return { files, skipped, chosen, zipped };
}

/** Files for an item that is open already: each one as it is, a zip too. */
export async function readUpload(list: Iterable<File>): Promise<Dropped> {
  const all = [...list];
  const own = all.filter((file) => !isJunk(file.name));
  take(room(), own.length, own.reduce((sum, file) => sum + file.size, 0));
  const files: FileContent[] = [];
  for (const file of own) {
    const data = new Uint8Array(await file.arrayBuffer());
    files.push({ path: file.name.normalize("NFC"), data, executable: isScript(data) });
  }
  return { files, skipped: all.filter((file) => isJunk(file.name)).map((file) => file.name) };
}

/** The files of a file picker. With a folder, each one has its path. */
export function readPicked(list: Iterable<File>): Promise<Drop> {
  const loose = [...list].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
  const names = loose.filter((l) => closed(l.path)).map((l) => l.path);
  return read(loose.filter((l) => !closed(l.path)), topOf(names));
}

/** `a/.git/x` and `a/.git/y` are one line: `a/.git`. */
function topOf(paths: string[]): string[] {
  const tops = paths.map((path) => {
    const parts = path.split("/");
    return parts.slice(0, parts.findIndex((_, i) => closed(parts.slice(0, i + 1).join("/"))) + 1).join("/");
  });
  return [...new Set(tops)].sort();
}

/** Everything below the dropped entries. The caller has to collect the entries before anything waits. */
export async function readEntries(entries: FileSystemEntry[]): Promise<Drop> {
  const loose: Loose[] = [];
  const skipped: string[] = [];
  let visits = 0;
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (++visits > MOST_VISITS) throw new Refused("limit_exceeded", { limit: "folders", max: MOST_VISITS, actual: visits });
    checkDepth(path);
    if (closed(path)) return void skipped.push(path);
    if (entry.isFile) {
      loose.push({ path, file: await new Promise<File>((done, failed) => (entry as FileSystemFileEntry).file(done, failed)) });
      return take(room(), loose.length, 0);
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      // A browser gives a part at a time
      const some = await new Promise<FileSystemEntry[]>((done, failed) => reader.readEntries(done, failed));
      if (!some.length) return;
      for (const child of some) await walk(child, `${path}/${child.name}`);
    }
  };
  for (const entry of entries) await walk(entry, entry.name);
  return read(loose, skipped.sort());
}

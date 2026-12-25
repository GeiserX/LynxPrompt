import { asText } from "../../packages/core/src/kinds";
import { isJunk, type FileContent } from "../../packages/core/src/paths";
import { Refused } from "../../packages/core/src/refused";
import { MOST_BYTES, MOST_ENTRIES, openZip } from "./zip";

/** What came in, and the names of what was not even read. */
export type Dropped = { files: FileContent[]; skipped: string[] };

/** One file with the path that it has in the drop. */
type Loose = { path: string; file: File };

/** Folders that are large and never part of an item. They are named, not opened. */
const closed = (path: string) => isJunk(path) || path.split("/").includes("node_modules");
const isZip = (name: string) => /\.(zip|skill)$/i.test(name);

function atMost(limit: "entries" | "bytes", max: number, actual: number): void {
  if (actual > max) throw new Refused("limit_exceeded", { limit, max, actual });
}

async function read(loose: Loose[], skipped: string[]): Promise<Dropped> {
  atMost("entries", MOST_ENTRIES, loose.length);
  atMost("bytes", MOST_BYTES, loose.reduce((sum, { file }) => sum + file.size, 0));
  const files: FileContent[] = [];
  for (const { path, file } of loose) {
    const data = new Uint8Array(await file.arrayBuffer());
    if (!path.includes("/") && isZip(path)) {
      // Several things at once: each zip becomes a folder with its name
      const folder = loose.length > 1 ? `${path.replace(/\.\w+$/, "")}/` : "";
      files.push(...(await openZip(data)).map((f) => ({ ...f, path: folder + f.path })));
    } else {
      // A browser does not say which files are executable
      files.push({ path, data, executable: data[0] === 0x23 && data[1] === 0x21 && asText(data) !== null });
    }
  }
  return { files, skipped };
}

/** The files of a file picker. With a folder, each one has its path. */
export function readPicked(list: Iterable<File>): Promise<Dropped> {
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
export async function readEntries(entries: FileSystemEntry[]): Promise<Dropped> {
  const loose: Loose[] = [];
  const skipped: string[] = [];
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (closed(path)) return void skipped.push(path);
    if (entry.isFile) {
      loose.push({ path, file: await new Promise<File>((done, failed) => (entry as FileSystemFileEntry).file(done, failed)) });
      return atMost("entries", MOST_ENTRIES, loose.length);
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

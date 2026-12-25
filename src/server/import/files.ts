import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ZipWriter } from "../../../packages/core/src";
import type { ImportSettings } from "./settings";
import { ImportStop } from "./rules";
import type { Plan } from "./plan";

/** An uploaded file that the operator export takes: read once before the first write, so that a file that cannot be read stops the job. */
export type Upload = { root: string; path: string; size: number; from: string };

export function readUploads(roots: ImportSettings["uploads"]): Upload[] {
  const out: Upload[] = [];
  for (const { root, folder } of roots) {
    const walk = (below: string) => {
      for (const entry of readdirSync(join(folder, below), { withFileTypes: true })) {
        const path = below ? `${below}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path);
        else if (!entry.isFile()) throw new Error("neither a file nor a folder");
        else {
          const from = join(folder, path);
          out.push({ root, path, size: readFileSync(from).length, from });
        }
      }
    };
    try {
      walk("");
    } catch {
      throw new ImportStop("source_unreachable", `A file in the upload folder ${root} cannot be read.`);
    }
  }
  return out.sort((a, b) => (`${a.root}/${a.path}` < `${b.root}/${b.path}` ? -1 : 1));
}

/** The real place of a path, also when its last folders do not exist yet. */
function placeOf(path: string): string {
  const at = resolve(path);
  try {
    return realpathSync.native(at);
  } catch {
    return at === dirname(at) ? at : join(placeOf(dirname(at)), basename(at));
  }
}
const holds = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

const exists = () => new ImportStop("export_folder", "IMPORT_EXPORT_FOLDER exists already.");

/** Refused before the import reads anything: what lies there may be the export of another run, and the copy of the uploads never changes. */
export function checkExportFolder(folder: string, uploads: ImportSettings["uploads"]): void {
  if (lstatSync(folder, { throwIfNoEntry: false })) throw exists();
  const place = placeOf(folder);
  for (const { root, folder: copy } of uploads) {
    if (holds(placeOf(copy), place) || holds(place, placeOf(copy))) throw new ImportStop("export_folder", `IMPORT_EXPORT_FOLDER and the folder ${root} of IMPORT_UPLOADS lie in each other.`);
  }
}

/** One zip after the other: its name below the export folder and what it holds. */
type Archive = { name: string; entries: { path: string; read: () => Buffer }[] };
function* archives(plan: Plan, uploads: Upload[]): Generator<Archive> {
  const texts = (files: Record<string, string>) => Object.entries(files).map(([path, text]) => ({ path, read: () => Buffer.from(text, "utf8") }));
  // An id is a name here, whatever is in it
  for (const [user, files] of plan.owners) yield { name: `owners/${encodeURIComponent(user)}.zip`, entries: texts(files) };
  const list = uploads.map(({ root, path, size }) => `${JSON.stringify({ root, path, size })}\n`).join("");
  yield {
    name: "operator.zip",
    entries: [
      ...texts({ ...plan.operator, "uploads.jsonl": list }),
      ...uploads.map((u) => ({ path: `uploads/${u.root}/${u.path}`, read: () => readFileSync(u.from) })),
    ],
  };
}

/** For the operator alone: nobody else on the machine can open the files. */
function writeNew(path: string, parts: Iterable<Uint8Array>): void {
  const file = openSync(path, "wx", 0o600);
  try {
    for (const part of parts) for (let at = 0; at < part.length; ) at += writeSync(file, part, at);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

export function writeExports(folder: string, plan: Plan, uploads: Upload[]): void {
  const [top, owners] = [resolve(folder), resolve(folder, "owners")];
  const firstNew = resolve(mkdirSync(dirname(top), { recursive: true, mode: 0o700 }) ?? top);
  // Not recursive: somebody can have made it since the check
  try {
    mkdirSync(top, { mode: 0o700 });
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "EEXIST" ? exists() : error;
  }
  mkdirSync(owners, { mode: 0o700 });
  for (const { name, entries } of archives(plan, uploads)) {
    const zip = new ZipWriter();
    writeNew(join(folder, name), (function* () {
      for (const { path, read } of entries) yield zip.file({ path, data: read(), executable: false });
      yield zip.end();
    })());
  }
  writeNew(join(folder, "ids.json"), [Buffer.from(`${JSON.stringify(plan.ids, null, 2)}\n`)]);
  // A new name is on the disk once the folder that holds it is
  for (let at = owners; ; at = dirname(at)) {
    const open = openSync(at, "r");
    try {
      fsyncSync(open);
    } finally {
      closeSync(open);
    }
    if (at === dirname(firstNew)) break;
  }
}

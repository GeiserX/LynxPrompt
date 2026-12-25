import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openZip, ZipWriter } from "../../../packages/core/src";
import { SettingsError, type ImportSettings } from "./settings";
import { ImportStop } from "./rules";
import type { Plan } from "./plan";

/** An uploaded file that the operator export takes: read once before the first write, so that a file that cannot be read stops the job. */
export type Upload = { root: string; path: string; size: number; sha256: string; from: string };

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export function readUploads(roots: ImportSettings["uploads"]): Upload[] {
  const out: Upload[] = [];
  for (const { root, folder } of roots) {
    const walk = (below: string) => {
      for (const entry of readdirSync(join(folder, below), { withFileTypes: true })) {
        const path = below ? `${below}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path);
        else if (!entry.isFile()) throw new Error("neither a file nor a folder");
        else {
          const data = readFileSync(join(folder, path));
          out.push({ root, path, size: data.length, sha256: sha256(data), from: join(folder, path) });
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

/** Refused before the import reads anything: what lies there may be the export of another run. */
export function checkExportFolder(folder: string): void {
  if (existsSync(folder) && readdirSync(folder).length) throw new SettingsError("IMPORT_EXPORT_FOLDER is not empty");
}

/** One zip after the other: its name below the export folder and what it holds. */
type Archive = { name: string; entries: { path: string; size: number; sha256: string; read: () => Buffer }[] };
function* archives(plan: Plan, uploads: Upload[]): Generator<Archive> {
  const texts = (files: Record<string, string>) =>
    Object.entries(files).map(([path, text]) => {
      const data = Buffer.from(text, "utf8");
      return { path, size: data.length, sha256: sha256(data), read: () => data };
    });
  // An id is a name here, whatever is in it
  for (const [user, files] of plan.owners) yield { name: `owners/${encodeURIComponent(user)}.zip`, entries: texts(files) };
  const list = uploads.map(({ root, path, size }) => `${JSON.stringify({ root, path, size })}\n`).join("");
  yield {
    name: "operator.zip",
    entries: [
      ...texts({ ...plan.operator, "uploads.jsonl": list }),
      ...uploads.map((u) => ({ path: `uploads/${u.root}/${u.path}`, size: u.size, sha256: u.sha256, read: () => readFileSync(u.from) })),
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

const idsText = (plan: Plan) => `${JSON.stringify(plan.ids, null, 2)}\n`;

export function writeExports(folder: string, plan: Plan, uploads: Upload[]): void {
  const owners = resolve(folder, "owners");
  const firstNew = resolve(mkdirSync(owners, { recursive: true, mode: 0o700 }) ?? owners);
  for (const { name, entries } of archives(plan, uploads)) {
    const zip = new ZipWriter();
    writeNew(join(folder, name), (function* () {
      for (const { path, read } of entries) yield zip.file({ path, data: read(), executable: false });
      yield zip.end();
    })());
  }
  writeNew(join(folder, "ids.json"), [Buffer.from(idsText(plan))]);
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

/** What in the folder differs from the plan, by the names of the files. */
export function compareExports(folder: string, plan: Plan, uploads: Upload[]): string[] {
  const names = new Set<string>();
  const wrong: string[] = [];
  for (const { name, entries } of archives(plan, uploads)) {
    names.add(name);
    try {
      const got = openZip(readFileSync(join(folder, name)), Infinity);
      const right = got.length === entries.length && entries.every(({ path, size, sha256: sum }, i) => {
        const data = got[i].name === path ? got[i].unpack(size) : null;
        return data !== null && data.length === size && sha256(data) === sum;
      });
      if (!right) wrong.push(name);
    } catch {
      wrong.push(name);
    }
  }
  names.add("ids.json");
  try {
    if (readFileSync(join(folder, "ids.json"), "utf8") !== idsText(plan)) wrong.push("ids.json");
  } catch {
    wrong.push("ids.json");
  }
  const there = [...readdirSync(join(folder, "owners")).map((n) => `owners/${n}`), ...readdirSync(folder).filter((n) => n !== "owners")];
  return [...wrong, ...there.filter((n) => !names.has(n))];
}

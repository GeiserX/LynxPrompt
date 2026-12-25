import { createHash } from "node:crypto";
import { byBytes, pathRule, setProblems, type FileContent } from "./paths";

export type FileEntry = { path: string; size: number; sha256: string; executable: boolean };
export type Manifest = { format: 1; files: FileEntry[] };

export const manifestOf = (files: FileContent[]): Manifest => ({
  format: 1,
  files: [...files].sort((a, b) => byBytes(a.path, b.path)).map(({ path, data, executable }) => ({
    path, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), executable,
  })),
});

/** The one stored form. Two versions are equal when their texts are. */
export const manifestText = (manifest: Manifest): string =>
  JSON.stringify({
    format: manifest.format,
    files: [...manifest.files]
      .sort((a, b) => byBytes(a.path, b.path))
      .map(({ path, size, sha256, executable }) => ({ path, size, sha256, executable })),
  });

/** Reads a manifest and refuses anything that manifest.md does not name. The errors hold no path. */
export function readManifest(text: string): Manifest {
  let value: Manifest;
  try {
    value = JSON.parse(text);
  } catch {
    // Its own error would show a part of the text
    throw new Error("not a manifest");
  }
  const keys = (v: object, want: string) => typeof v === "object" && v !== null && Object.keys(v).sort().join() === want;
  const entry = (f: FileEntry) =>
    keys(f, "executable,path,sha256,size") && typeof f.path === "string" && pathRule(f.path) === null &&
    Number.isSafeInteger(f.size) && f.size >= 0 && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256) && typeof f.executable === "boolean";
  if (!keys(value, "files,format") || value.format !== 1 || !Array.isArray(value.files) || value.files.length === 0 || !value.files.every(entry)) {
    throw new Error("not a manifest");
  }
  if (setProblems(value.files.map((f) => f.path)).length) throw new Error("not a manifest");
  return value;
}

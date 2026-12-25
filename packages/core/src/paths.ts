import spec from "../../../spec/paths.json";
import { LIMITS, type Limit } from "./limits";
import { Refused } from "./refused";

export type PathProblem = { path: string; rule: string };
export type FileContent = { path: string; data: Uint8Array; executable: boolean };

const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).length;

/** The order of a manifest: by the UTF-8 bytes, which is the order of the code points. */
export function byBytes(a: string, b: string): number {
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  const at = x.findIndex((byte, i) => byte !== y[i]);
  return at < 0 ? x.length - y.length : at < y.length ? x[at] - y[at] : 1;
}

/** The text of the bytes, or null when they are not UTF-8. A byte order mark stays in it. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** What `path_hidden_character` finds. */
export const HIDDEN = /[\p{Cf}\u2028\u2029\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u115f\u1160\u3164\uffa0\u2800]|(?! )\p{Zs}/u;
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\.|$)/i;

/** In the order of `rules` in paths.json. */
const RULES: [string, (path: string, segments: string[]) => boolean][] = [
  ["path_not_utf8", (p) => !p.isWellFormed()],
  ["path_empty", (p) => p === ""],
  ["path_too_long", (p) => size(p) > LIMITS.pathBytes],
  ["path_control_character", (p) => /\p{Cc}/u.test(p)],
  ["path_hidden_character", (p) => HIDDEN.test(p)],
  ["path_backslash", (p) => p.includes("\\")],
  ["path_absolute", (p) => p.startsWith("/")],
  ["path_drive_letter", (p) => /^[A-Za-z]:/.test(p)],
  ["path_empty_segment", (_, s) => s.includes("")],
  ["path_dot_segment", (_, s) => s.includes(".") || s.includes("..")],
  ["path_segment_too_long", (_, s) => s.some((x) => size(x) > LIMITS.pathSegmentBytes)],
  ["path_reserved_character", (p) => /[<>:"|?*]/.test(p)],
  ["path_trailing_dot_or_space", (_, s) => s.some((x) => /[. ]$/.test(x))],
  ["path_reserved_name", (_, s) => s.some((x) => DEVICE.test(x))],
  ["path_not_nfc", (p) => p !== p.normalize("NFC")],
];

/** The first rule of paths.json that a path breaks, or null. */
export function pathRule(path: string): string | null {
  const segments = path.split("/");
  return RULES.find(([, broken]) => broken(path, segments))?.[0] ?? null;
}

/** Paths with one key are one file on some file system. The second round is for `ẞ`, which becomes `ß` and only then `ss`. */
export const pathKey = (path: string) => path.normalize("NFD").toUpperCase().toLowerCase().toUpperCase().toLowerCase().normalize("NFC");

const JUNK = new Set(spec.junk.segments.map(pathKey));
export const isJunk = (path: string) => path.split("/").some((s) => JUNK.has(pathKey(s)));

/** One place in the tree of all paths, whatever the case of its name: the names it was given, and what it is. */
type Place = { names: Set<string>; file: boolean; inside: Map<string, Place> };

/**
 * What is wrong with the paths of one version together. Names every path that
 * takes part. It goes through every path once, so its time grows with their
 * length only: the key of a path is the keys of its segments.
 */
export function setProblems(paths: string[]): PathProblem[] {
  const times = new Map<string, number>();
  for (const p of paths) times.set(p, (times.get(p) ?? 0) + 1);
  const root: Place = { names: new Set(), file: false, inside: new Map() };
  const ways = [...times].map(([path, count]) => {
    const names = path.split("/");
    let at = root;
    const way = pathKey(path).split("/").map((key, i) => {
      if (!at.inside.has(key)) at.inside.set(key, { names: new Set(), file: false, inside: new Map() });
      at = at.inside.get(key)!;
      at.names.add(names[i]);
      return at;
    });
    at.file = true;
    return { path, count, way, end: at };
  });
  return ways.flatMap(({ path, count, way, end }) => {
    if (count > 1) return [{ path, rule: "path_duplicate" }];
    if (end.inside.size || way.some((place) => place !== end && place.file)) return [{ path, rule: "path_file_and_folder" }];
    if (way.some((place) => place.names.size > 1)) return [{ path, rule: "path_collision" }];
    return [];
  });
}

export function checkSet(paths: string[]): void {
  const problems = setProblems(paths);
  if (problems.length) throw new Refused("path_refused", { paths: problems });
}

/** The version that an edit makes: the base, minus `deleted`, plus the uploaded files, in manifest order. */
export function editFiles(base: FileContent[], deleted: string[], uploaded: FileContent[]): FileContent[] {
  const names = uploaded.map((f) => f.path);
  const problems = names.flatMap((path): PathProblem[] => { const rule = pathRule(path); return rule ? [{ path, rule }] : []; });
  if (problems.length) throw new Refused("path_refused", { paths: problems });
  const junk = names.filter(isJunk).sort(byBytes);
  if (junk.length) throw new Refused("junk_files", { paths: junk });
  if (new Set(names).size !== names.length) checkSet(names);
  const files = new Map(base.map((f) => [f.path, f]));
  const unknown = deleted.filter((p) => !files.has(p));
  if (unknown.length) throw new Refused("edit_refused", { rule: "delete_unknown", paths: unknown });
  const both = deleted.filter((p) => uploaded.some((f) => f.path === p));
  if (both.length) throw new Refused("edit_refused", { rule: "delete_and_upload", paths: both });
  deleted.forEach((p) => files.delete(p));
  uploaded.forEach((f) => files.set(f.path, f));

  const result = [...files.values()].sort((a, b) => byBytes(a.path, b.path));
  checkSet(result.map((f) => f.path));
  const totals: [Limit, number][] = [
    ["filesPerVersion", result.length],
    ["unpackedBytesPerVersion", result.reduce((sum, f) => sum + f.data.length, 0)],
  ];
  for (const [limit, actual] of totals) {
    if (actual > LIMITS[limit]) throw new Refused("limit_exceeded", { limit, max: LIMITS[limit], actual });
  }
  return result;
}

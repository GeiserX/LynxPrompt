// Small versions of the rules in spec/, only to prove that the examples there
// are right. This is not product code and no product code may import it.
import { createDecipheriv, createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import YAML from "yaml";

export const ROOT = join(__dirname, "../..");
export const readText = (file: string) => readFileSync(join(ROOT, "spec", file), "utf8");
export const readJson = (file: string): any => JSON.parse(readText(file));

const LIMITS: Record<string, { value: number }> = readJson("limits.json").limits;
const KINDS = readJson("kinds.json");
const JUNK: string[] = readJson("paths.json").junk.segments;
export const limit = (key: string) => LIMITS[key].value;
export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export type PathProblem = { path: string; rule: string };
export class Refused extends Error {
  constructor(public code: string, public details: Record<string, unknown> = {}) {
    super(`${code} ${JSON.stringify(details)}`);
  }
}

// ---- paths

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])$/i;

const HIDDEN = /[\p{Cf}\u2028\u2029\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u115f\u1160\u3164\uffa0\u2800]|(?! )\p{Zs}/u;

/** The first rule of paths.json that a path breaks, or null. */
export function pathRule(path: string): string | null {
  const segments = path.split("/");
  const checks: [string, boolean][] = [
    ["path_not_utf8", !path.isWellFormed()],
    ["path_empty", path === ""],
    ["path_too_long", bytes(path) > limit("pathBytes")],
    ["path_control_character", /\p{Cc}/u.test(path)],
    ["path_hidden_character", HIDDEN.test(path)],
    ["path_backslash", path.includes("\\")],
    ["path_absolute", path.startsWith("/")],
    ["path_drive_letter", /^[A-Za-z]:/.test(path)],
    ["path_empty_segment", segments.includes("")],
    ["path_dot_segment", segments.some((s) => s === "." || s === "..")],
    ["path_segment_too_long", segments.some((s) => bytes(s) > limit("pathSegmentBytes"))],
    ["path_reserved_character", /[<>:"|?*]/.test(path)],
    ["path_trailing_dot_or_space", segments.some((s) => /[. ]$/.test(s))],
    ["path_reserved_name", segments.some((s) => DEVICE.test(s.split(".")[0].replace(/ +$/, "")))],
    ["path_not_nfc", path !== path.normalize("NFC")],
  ];
  return checks.find(([, broken]) => broken)?.[0] ?? null;
}

export const pathKey = (p: string) => p.normalize("NFD").toUpperCase().toLowerCase().toUpperCase().toLowerCase().normalize("NFC");
const foldersOf = (p: string) => p.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"));
const JUNK_KEYS = new Set(JUNK.map(pathKey));
export const isJunk = (path: string) => path.split("/").some((s) => JUNK_KEYS.has(pathKey(s)));

export function setProblems(paths: string[]): PathProblem[] {
  const files = new Map<string, Set<string>>();
  const folders = new Map<string, Set<string>>();
  const put = (map: Map<string, Set<string>>, p: string) => map.set(pathKey(p), (map.get(pathKey(p)) ?? new Set()).add(p));
  for (const p of paths) {
    put(files, p);
    for (const f of foldersOf(p)) put(folders, f);
  }
  const out: PathProblem[] = [];
  for (const p of new Set(paths)) {
    const mine = foldersOf(p);
    if (paths.filter((x) => x === p).length > 1) out.push({ path: p, rule: "path_duplicate" });
    else if (folders.has(pathKey(p)) || mine.some((f) => files.has(pathKey(f)))) out.push({ path: p, rule: "path_file_and_folder" });
    else if (files.get(pathKey(p))!.size > 1 || mine.some((f) => folders.get(pathKey(f))!.size > 1)) out.push({ path: p, rule: "path_collision" });
  }
  return out;
}

/** The paths after an edit. Throws what the server answers. */
export function applyEdit(base: string[], deleted: string[], zip: string[]): string[] {
  const unknown = deleted.filter((p) => !base.includes(p));
  if (unknown.length) throw new Refused("edit_refused", { rule: "delete_unknown", paths: unknown });
  const both = deleted.filter((p) => zip.includes(p));
  if (both.length) throw new Refused("edit_refused", { rule: "delete_and_upload", paths: both });
  const result = [...new Set([...base.filter((p) => !deleted.includes(p)), ...zip])].sort(byBytes);
  const problems = setProblems(result);
  if (problems.length) throw new Refused("path_refused", { paths: problems });
  return result;
}

/** The limits of the version that an edit makes. The zip has passed its own limits before. */
export function checkMerged(base: { path: string; size: number }[], deleted: string[], zip: { path: string; size: number }[]) {
  const sizes = new Map([...base.filter((f) => !deleted.includes(f.path)), ...zip].map((f) => [f.path, f.size]));
  const totals: [string, number][] = [["filesPerVersion", sizes.size], ["unpackedBytesPerVersion", [...sizes.values()].reduce((a, b) => a + b, 0)]];
  for (const [key, actual] of totals) if (actual > limit(key)) throw new Refused("limit_exceeded", { limit: key, max: limit(key), actual });
  return { files: totals[0][1], bytes: totals[1][1] };
}

// ---- kinds

function text(data: Buffer): string | null {
  const value = data.toString("utf8");
  return Buffer.from(value, "utf8").equals(data) && !value.includes("\0") ? value : null;
}

/** The YAML between the first two `---` lines, or null when there is none. Throws when it is not YAML. */
function frontmatter(value: string): any {
  const match = /^---\r?\n([\s\S]*?\r?\n)---(\r?\n|$)/.exec(value);
  if (!match) return null;
  if (bytes(match[1]) > KINDS.frontmatterBytes) throw new Error("too long");
  const doc = YAML.parseDocument(match[1], { uniqueKeys: false });
  if (doc.errors.length) throw doc.errors[0];
  (function check(node: any): void {
    if (YAML.isAlias(node)) throw new Error("an alias");
    if (YAML.isMap(node)) {
      const keys = node.items.map((pair: any) => pair.key?.value);
      if (keys.some((key: unknown) => typeof key !== "string") || new Set(keys).size !== keys.length) throw new Error("a key that is no text, or stands twice");
      node.items.forEach((pair: any) => check(pair.value));
    }
    if (YAML.isSeq(node)) node.items.forEach(check);
  })(doc.contents);
  return doc.toJS();
}

export function kindRule(kind: string, files: Map<string, Buffer>): string | null {
  const [name, data] = [...files][0] ?? ["", Buffer.alloc(0)];
  const checks: Record<string, () => boolean> = {
    skill_file_missing: () => !files.has("SKILL.md"),
    skill_frontmatter_invalid: () => {
      try {
        const { name: id, description } = frontmatter(text(files.get("SKILL.md")!) ?? "") ?? {};
        return !(
          typeof id === "string" && new RegExp(KINDS.skillName).test(id) && id.length <= KINDS.skillNameCharacters &&
          typeof description === "string" && description.length > 0 && [...description].length <= limit("descriptionCharacters")
        );
      } catch {
        return true;
      }
    },
    not_one_file: () => files.size !== 1,
    file_in_folder: () => name.includes("/"),
    not_text: () => text(data) === null,
    not_markdown: () => !name.endsWith(".md"),
    not_mcp_json: () => {
      try {
        const value = JSON.parse(data.toString("utf8"));
        const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
        return !(name.endsWith(".json") && isObject(value) && Object.keys(value).join() === "mcpServers" && isObject(value.mcpServers));
      } catch {
        return true;
      }
    },
  };
  return KINDS.kinds[kind].rules.find((rule: string) => checks[rule]()) ?? null;
}

// ---- zip

/** The unpacked bytes, at most `max`, and how many packed bytes they took. Throws when the data does not unpack. */
function unpack(method: number, packed: Buffer, max: number): { data: Buffer; used: number } {
  if (method !== 8) return { data: packed, used: packed.length };
  try {
    const { buffer, engine } = inflateRawSync(packed, { maxOutputLength: max, info: true } as object) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    return { data: buffer, used: engine.bytesWritten };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_BUFFER_TOO_LARGE") throw error;
    return { data: Buffer.alloc(max), used: packed.length };
  }
}

function holdsContent(method: number, packed: Buffer): boolean {
  try {
    const { data, used } = unpack(method, packed, 1);
    return data.length > 0 || used !== packed.length;
  } catch {
    return true;
  }
}

/** The extra fields of one header, or null when a length runs over the end. */
function extraFields(extra: Buffer): { id: number; data: Buffer }[] | null {
  const out = [];
  for (let at = 0; at + 4 <= extra.length; ) {
    const end = at + 4 + extra.readUInt16LE(at + 2);
    if (end > extra.length) return null;
    out.push({ id: extra.readUInt16LE(at), data: extra.subarray(at + 4, end) });
    at = end;
  }
  const whole = out.reduce((n, f) => n + 4 + f.data.length, 0) === extra.length;
  return whole && out.filter((f) => f.id === 1).length < 2 ? out : null;
}

/** Replaces each value that is all ones by the next one of the ZIP64 field, when there is such a field. */
function wide(extra: Buffer, values: number[]): number[] {
  const field = extraFields(extra)?.find((f) => f.id === 1)?.data;
  let at = 0;
  return values.map((v) => (v === ONES && field && at + 8 <= field.length ? Number(field.readBigUInt64LE((at += 8) - 8)) : v));
}

const ONES = 0xffffffff;
export type ReadFile = { path: string; data: Buffer; executable: boolean };

export function readZip(zip: Buffer, use: "create" | "edit", kind?: string): ReadFile[] {
  const refuse = (rule: string, path?: string) => new Refused("archive_refused", path === undefined ? { rule } : { rule, path });
  const mark = Buffer.from("504b0506", "hex");
  const end = zip.lastIndexOf(mark);
  if (end < 0 || end + 22 > zip.length || end + 22 + zip.readUInt16LE(end + 20) !== zip.length) throw refuse("not_a_zip");
  let [disk, startDisk, here, count] = [4, 6, 8, 10].map((at) => zip.readUInt16LE(end + at));
  let [length, start] = [12, 16].map((at) => zip.readUInt32LE(end + at));
  let directoryEnd = end;
  if (end >= 76 && zip.readUInt32LE(end - 20) === 0x07064b50) {
    directoryEnd = Number(zip.readBigUInt64LE(end - 12));
    const ordinary = [disk, startDisk, here, count, length, start];
    if (directoryEnd !== end - 76 || zip.readBigUInt64LE(directoryEnd + 4) !== 44n || zip.readUInt32LE(directoryEnd) !== 0x06064b50 || zip.readUInt32LE(end - 16) !== 0 || zip.readUInt32LE(end - 4) > 1) throw refuse("not_a_zip");
    [disk, startDisk] = [16, 20].map((at) => zip.readUInt32LE(directoryEnd + at));
    [here, count, length, start] = [24, 32, 40, 48].map((at) => Number(zip.readBigUInt64LE(directoryEnd + at)));
    const real = [disk, startDisk, here, count, length, start];
    if (ordinary.some((v, i) => v !== real[i] && v !== [0xffff, 0xffff, 0xffff, 0xffff, ONES, ONES][i])) throw refuse("not_a_zip");
  }
  if (disk !== 0 || startDisk !== 0 || here !== count) throw refuse("not_a_zip");
  if (count > limit("rawZipEntries")) {
    throw new Refused("limit_exceeded", { limit: "rawZipEntries", max: limit("rawZipEntries"), actual: count });
  }
  if (start + length !== directoryEnd) throw refuse("not_a_zip");

  type Entry = { raw: Buffer; name: string; flags: number; method: number; crc: number; packed: number; size: number; mode: number; dos: number; at: number; extra: Buffer };
  const entries: Entry[] = [];
  let pos = start;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > directoryEnd || zip.readUInt32LE(pos) !== 0x02014b50) throw refuse("not_a_zip");
    const [nameLength, extraLength, commentLength, entryDisk] = [28, 30, 32, 34].map((at) => zip.readUInt16LE(pos + at));
    const raw = zip.subarray(pos + 46, pos + 46 + nameLength);
    const extra = zip.subarray(pos + 46 + nameLength, pos + 46 + nameLength + extraLength);
    const [size, packed, at] = wide(extra, [24, 20, 42].map((o) => zip.readUInt32LE(pos + o)));
    if (entryDisk !== 0) throw refuse("not_a_zip");
    entries.push({
      raw, name: raw.toString("utf8"), flags: zip.readUInt16LE(pos + 8), method: zip.readUInt16LE(pos + 10), crc: zip.readUInt32LE(pos + 16),
      packed, size, mode: zip.readUInt16LE(pos + 40), dos: zip.readUInt16LE(pos + 38), at, extra,
    });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  if (pos !== directoryEnd) throw refuse("not_a_zip");

  const unreadable = entries.find((e) => !extraFields(e.extra));
  if (unreadable) throw refuse("broken", unreadable.name);

  // Structure: in the order of their places in the file, the entries fill it from
  // its first byte to the directory, and both headers of each say the same.
  let next = 0;
  const data = new Map<Entry, Buffer>();
  const inPlace = [...entries].sort((a, b) => a.at - b.at);
  for (const [i, e] of inPlace.entries()) {
    const wrong = refuse("broken", e.name);
    if (e.at !== next) throw i === 0 ? refuse("broken") : wrong;
    if (e.at + 30 > start || zip.readUInt32LE(e.at) !== 0x04034b50) throw wrong;
    const nameLength = zip.readUInt16LE(e.at + 26);
    const from = e.at + 30 + nameLength + zip.readUInt16LE(e.at + 28);
    const to = from + e.packed;
    const extra = zip.subarray(e.at + 30 + nameLength, from);
    if (to > start || !zip.subarray(e.at + 30, e.at + 30 + nameLength).equals(e.raw)) throw wrong;
    if (zip.readUInt16LE(e.at + 6) !== e.flags || zip.readUInt16LE(e.at + 8) !== e.method) throw wrong;
    for (const fields of [extraFields(e.extra), extraFields(extra)]) {
      if (!fields || fields.some((f) => f.id === 0x7075 && !f.data.subarray(5).equals(e.raw))) throw wrong;
    }
    const streamed = (e.flags & 8) !== 0;
    const crc = zip.readUInt32LE(e.at + 14);
    const [size, packed] = wide(extra, [22, 18].map((o) => zip.readUInt32LE(e.at + o)));
    const says = (value: number, real: number) => value === real || (streamed && (value === 0 || value === ONES));
    if (!says(crc, e.crc) || !says(packed, e.packed) || !says(size, e.size)) throw wrong;
    data.set(e, zip.subarray(from, to));
    if (e.name.endsWith("/") && (e.size > 0 || e.crc !== 0 || holdsContent(e.method, data.get(e)!))) throw wrong;
    next = to;
    if (streamed) {
      const tail = zip.subarray(to, inPlace[i + 1]?.at ?? start);
      const body = tail.length % 8 === 0 && tail.length >= 16 && tail.readUInt32LE(0) === 0x08074b50 ? tail.subarray(4) : tail;
      const sums = body.length === 12 ? [4, 8].map((o) => body.readUInt32LE(o)) : body.length === 20 ? [4, 12].map((o) => Number(body.readBigUInt64LE(o))) : null;
      if (!sums || body.readUInt32LE(0) !== e.crc || sums[0] !== e.packed || sums[1] !== e.size) throw wrong;
      next = to + tail.length;
    }
  }
  if (next !== start) throw refuse("broken");

  for (const e of entries) {
    const type = e.mode & 0o170000;
    if (e.flags & 1) throw refuse("encrypted", e.name);
    if (type === 0o120000) throw refuse("link", e.name);
    const folder = type === 0o040000 || (e.dos & 0x10) !== 0;
    if (![0, 0o100000, 0o040000].includes(type) || (folder && !e.name.endsWith("/"))) throw refuse("special_file", e.name);
    if (e.method !== 0 && e.method !== 8) throw refuse("unsupported_method", e.name);
  }
  const twice = entries.find((e, i) => entries.findIndex((o) => o.raw.equals(e.raw)) !== i);
  if (twice) throw refuse("duplicate_entry", twice.name);

  const problems = entries.flatMap((e) => {
    const rule = Buffer.from(e.name, "utf8").equals(e.raw) ? pathRule(e.name.replace(/\/$/, "")) : "path_not_utf8";
    return rule ? [{ path: e.name, rule }] : [];
  });
  if (problems.length) throw new Refused("path_refused", { paths: problems });

  let files = entries.filter((e) => !e.name.endsWith("/")).map((e) => ({ e, path: e.name }));
  const junk = files.filter((f) => isJunk(f.path)).map((f) => f.path).sort(byBytes);
  if (junk.length) throw new Refused("junk_files", { paths: junk });
  if (files.length > limit("filesPerVersion")) {
    throw new Refused("limit_exceeded", { limit: "filesPerVersion", max: limit("filesPerVersion"), actual: files.length });
  }
  const top = files[0]?.path.split("/")[0];
  if (use === "create" && files.length && files.every((f) => f.path.startsWith(`${top}/`))) {
    files = files.map((f) => ({ ...f, path: f.path.slice(top.length + 1) }));
  }
  const clashes = setProblems(files.map((f) => f.path));
  if (clashes.length) throw new Refused("path_refused", { paths: clashes });

  const max = limit("unpackedBytesPerVersion");
  let left = max;
  const out = files.map(({ e, path }) => {
    const packed = data.get(e)!;
    let got: { data: Buffer; used: number };
    try {
      got = unpack(e.method, packed, left + 1);
    } catch {
      throw refuse("broken", path);
    }
    if (got.data.length > left) throw new Refused("limit_exceeded", { limit: "unpackedBytesPerVersion", max, actual: max + 1, path });
    left -= got.data.length;
    if (got.data.length !== e.size) throw refuse("size_mismatch", path);
    if (got.used !== packed.length || crc32(got.data) !== e.crc) throw refuse("broken", path);
    return { path, data: got.data, executable: (e.mode & 0o100) !== 0 };
  });

  const wrong = kind ? kindRule(kind, new Map(out.map((f) => [f.path, f.data]))) : null;
  if (wrong) throw new Refused("kind_refused", { kind, rule: wrong });
  return out.sort((a, b) => byBytes(a.path, b.path));
}

// ---- manifest

export const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
export type FileEntry = { path: string; size: number; sha256: string; executable: boolean };
export type Manifest = { format: number; files: FileEntry[] };

export const canonicalManifest = (m: Manifest) =>
  JSON.stringify({
    format: 1,
    files: [...m.files].sort((a, b) => byBytes(a.path, b.path)).map(({ path, size, sha256: digest, executable }) => ({ path, size, sha256: digest, executable })),
  });

export function validManifest(m: Manifest): boolean {
  const keys = (v: object, want: string) => Object.keys(v).sort().join() === want;
  return (
    keys(m, "files,format") && m.format === 1 && m.files.length > 0 &&
    m.files.every((f) => keys(f, "executable,path,sha256,size") && pathRule(f.path) === null && Number.isInteger(f.size) && f.size >= 0 && /^[0-9a-f]{64}$/.test(f.sha256) && typeof f.executable === "boolean") &&
    setProblems(m.files.map((f) => f.path)).length === 0
  );
}

// ---- sealing

export const keyId = (key: Buffer) => createHmac("sha256", key).update("lynxprompt key id 1").digest().subarray(0, 8);

export function open(sealed: Buffer, keys: Buffer[], boundData: string): Buffer {
  if (sealed.length < 37 || sealed[0] !== 1) throw new Error("not a sealed value");
  const key = keys.find((k) => keyId(k).equals(sealed.subarray(1, 9)));
  if (!key) throw new Error("unknown key id");
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(9, 21));
  decipher.setAAD(Buffer.from(boundData, "utf8"));
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(21, -16)), decipher.final()]);
}

// ---- install paths

export type InstallGroup = { kind: string; what: string; project: string[]; user: string[]; userOnWindows?: string[]; source: string };

const NOT_BELOW: string[] = readJson("install-paths.json").ownFile.notBelow;

export function matchesPattern(pattern: string, path: string, skill?: string): boolean {
  const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const ownFile = /^\*\*\/[^/*<]+$/.test(pattern);
  const source = pattern
    .split(/(<name>|\*\*\/|\/\*\*$|\*)/)
    .map((part) => {
      if (part === "<name>") return escape(skill ?? "\0");
      if (part === "**/") return ownFile ? "((?:[^/]+/)*)" : "((?:(?!\\.)[^/]+/)*)";
      if (part === "/**") return "/.+";
      if (part === "*") return "[^/]+";
      return escape(part);
    })
    .join("");
  const found = new RegExp(`^${source}$`).exec(path);
  if (!found) return false;
  const folders = found.slice(1).flatMap((part) => part.split("/").slice(0, -1).map(pathKey));
  if (folders.includes("node_modules")) return false;
  const dot = folders.findIndex((f) => f.startsWith("."));
  return dot < 0 || !folders.slice(dot).some((f) => NOT_BELOW.includes(f));
}

export const GROUPS: InstallGroup[] = Object.values(readJson("install-paths.json").agents as Record<string, { groups: InstallGroup[] }>).flatMap((a) => a.groups);

export function mayInstall(where: "project" | "user", kind: string, path: string, skill?: string, windows = false): boolean {
  const relative = path.replace(/^(~|%APPDATA%)\//, "");
  if (where === "project" && relative !== path) return false;
  if (pathRule(relative) !== null || isJunk(relative)) return false;
  if (where === "user" && relative === path) return false;
  if (skill !== undefined && !(new RegExp(KINDS.skillName).test(skill) && skill.length <= KINDS.skillNameCharacters)) return false;
  if (path.startsWith("~/.claude/skills/synced/")) return false;
  return GROUPS.filter((g) => g.kind === kind && !(where === "user" && kind === "mcp")).some((g) =>
    (where === "project" ? g.project : [...g.user, ...(windows ? (g.userOnWindows ?? []) : [])]).some((p) => matchesPattern(p, path, skill))
  );
}

/** What a client proposes for an `instructions` item whose place nobody knows. */
export const proposedPlace = (file: string): string | null =>
  [file, ...readJson("install-paths.json").defaults.unknownInstructions.folders.map((f: string) => `${f}/${file}`)].find((p) => mayInstall("project", "instructions", p)) ?? null;

/** The ids of items that cannot be installed together. */
export function clashes(items: { id: string; paths: string[] }[]): string[] {
  const wrong = new Set(setProblems(items.flatMap((i) => i.paths)).map((p) => p.path));
  return items.filter((i) => i.paths.some((p) => wrong.has(p))).map((i) => i.id);
}

// ---- clients

export function serverCheck(address: string): "ok" | "ask" | "refused" {
  if (!/^https?:\/\//.test(address)) return "refused";
  const url = new URL(address);
  if (url.username || url.password) return "refused";
  if (url.protocol === "https:") return "ok";
  const host = url.hostname;
  if (host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host)) return "ok";
  const four = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host.split(".").map(Number) : null;
  const near = four
    ? four[0] === 10 || (four[0] === 172 && four[1] >= 16 && four[1] < 32) || (four[0] === 192 && four[1] === 168) || (four[0] === 100 && four[1] >= 64 && four[1] < 128)
    : /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host) || (!host.includes(".") && !host.startsWith("[")) || /\.(local|internal|home\.arpa)$/.test(host);
  return near ? "ask" : "refused";
}

export function consent(c: { mine: boolean; kind: string; group: string; change: string; terminal: boolean; exact: boolean }): "go" | "ask" | "refuse" {
  if (c.mine || c.change === "none" || (c.kind === "instructions" && c.group === "instructions")) return "go";
  if (c.exact) return "go";
  return c.terminal ? "ask" : "refuse";
}

/** What this person agreed to on this machine decides, not the tracking file. */
export const changeOf = (agreed: number | null, version: number) => (agreed === null ? "first" : agreed === version ? "none" : "newer");

export function shown(value: string, ci: boolean): string {
  const visible = [...value].map((c) => (/\p{Cc}/u.test(c) || HIDDEN.test(c) ? `\\u{${c.codePointAt(0)!.toString(16)}}` : c)).join("").replace(/(lpr?_)[0-9a-f]{16}[0-9a-z]*/gi, "$1…");
  return ci ? visible.replace(/:(?=:)/g, ": ").replace(/##(?=[a-z]*\[)/gi, "## ") : visible;
}

type Entry = { path: string; sha256: string; local?: string; executable?: boolean; also?: string[] };
export function planUpdate(old: Entry[], files: Entry[], next: Entry[]) {
  // Two names of one file become the new one, which then counts as another file than the same bytes under the old one
  const nameOf = (path: string) => next.find((n) => files.some((f) => [f.path, ...(f.also ?? [])].includes(path) && [f.path, ...(f.also ?? [])].includes(n.path)))?.path ?? path;
  const tracked = old.map((f) => ({ ...f, path: nameOf(f.path) }));
  const disk = files.map((f) => ({ ...f, path: nameOf(f.path) }));
  const isRespelled = (p: string) => files.some((f) => nameOf(f.path) === p && f.path !== p) && !old.some((f) => f.path === p);
  const at = (list: Entry[], path: string) => {
    const file = list.find((f) => f.path === path);
    return file && `${file.local ?? file.sha256} ${file.executable ?? false}`;
  };
  const paths = [...new Set([...tracked, ...next].map((f) => f.path))];
  const changed = (p: string) => at(disk, p) !== undefined && at(disk, p) !== at(tracked, p) && at(disk, p) !== at(next, p);
  return {
    write: paths.filter((p) => at(next, p) !== undefined && (at(disk, p) !== at(next, p) || isRespelled(p)) && !changed(p)),
    remove: paths.filter((p) => at(next, p) === undefined && at(disk, p) !== undefined && !changed(p)),
    refuse: paths.filter(changed),
  };
}

// ---- access and changes

const ACCESS = readJson("access.json");

/** `mayPublish` is the switch of the owner, `marked` the stored visibility. */
export function decide(action: string, actor: string, marked: "private" | "public", mayPublish: boolean): string {
  const rule = ACCESS.actions[action];
  const seen = ACCESS.readsPublic.includes(action) && !mayPublish ? "private" : marked;
  if ((rule.any ?? rule[seen])[actor] !== "allow") return "not_found";
  const opens = action === "collection.publish" || marked === "public";
  return ACCESS.makesPublic.includes(action) && opens && !mayPublish ? "publishing_off" : "allow";
}

type Base = { itemId: string; baseVersion: number; baseCollectionId: string };
type Step = { op: string; items?: Base[]; to?: string } & Partial<Base>;
export function runChanges(steps: Step[]) {
  const rows: Record<string, { version: number; collection: string }> = { "item-1": { version: 7, collection: "A" }, "item-2": { version: 1, collection: "A" } };
  const answers = steps.map((step) => {
    if (step.op === "rename") return "ok";
    const bases = step.items ?? [step as Base];
    if (new Set(bases.map((b) => b.itemId)).size !== bases.length) return "invalid_request";
    if (bases.some((b) => !rows[b.itemId])) return "not_found";
    if (bases.some((b) => rows[b.itemId].version !== b.baseVersion)) return "version_conflict";
    if (bases.some((b) => rows[b.itemId].collection !== b.baseCollectionId)) return "changed_since_read";
    if (step.op === "move" && bases.some((b) => rows[b.itemId].collection === step.to)) return "invalid_request";
    for (const b of bases) {
      if (step.op === "move") rows[b.itemId].collection = step.to!;
      else if (step.op === "delete") delete rows[b.itemId];
      else rows[b.itemId].version++;
    }
    return "ok";
  });
  return { answers, rows };
}

export function reviewAnswer(c: { change: string; mayPublish: boolean; base: string; request: string }): string {
  if (c.change === "publish" && c.request === "missing") return "invalid_request";
  if (!c.mayPublish) return "publishing_off";
  if (c.base === "old") return c.change === "publish" ? "changed_since_read" : "version_conflict";
  if (c.request === "right") return "ok";
  return c.request === "missing" ? "review_required" : "review_outdated";
}

/** Runs behind the lock of the instance and then of the account. */
export function store(c: { user: number; instance: number; add: number[]; free?: number; unchanged?: boolean }) {
  let instance = c.instance - (c.free ?? 0);
  const answers = c.add.map((unpacked) => {
    if (c.unchanged) return { answer: "ok" };
    const charge = Math.max(limit("countedBytesPerVersion"), unpacked);
    const user = c.user - (c.free ?? 0) + charge;
    if (user > limit("storedBytesPerUser")) return { answer: "limit_exceeded", actual: user };
    if (instance + charge > limit("storedBytesPerInstance")) return { answer: "instance_full" };
    instance += charge;
    return { answer: "ok" };
  });
  return { answers, instance };
}

type Named = { mine: boolean; personal: boolean };
export function newToken(c: { role: string; scope: string; collection: Named | null }): string {
  if ((c.scope === "collection") !== (c.collection !== null)) return "invalid_request";
  if (c.role === "read_link" && c.scope !== "collection") return "invalid_request";
  if (c.collection && !c.collection.mine) return "not_found";
  return c.role === "read_link" && c.collection!.personal ? "personal_collection" : "ok";
}

export function oldPage(path: string, items: string[], mayRead: boolean): string | null {
  const prefixes: string[] = readJson("v1.json").pages.prefixes;
  const last = path.split("/").at(-1)!;
  const id = last.slice(prefixes.find((p) => last.startsWith(p))?.length ?? 0);
  return mayRead && items.includes(id) ? id : null;
}

/** What a run of `rewrap` leaves behind, by the keys that its last look finds. */
export function rewrapEnd(found: string[], current: string, previous: string) {
  const success = found.every((k) => k === current);
  return { success, keyCheck: success ? current : previous };
}

export function checkField(field: string, value: string | null, kind = "instructions"): { stored: string | null } | { answer: string } {
  const characters = (key: string) => [...value!].length <= limit(key);
  const bad = { answer: "invalid_request" };
  if (field === "repositoryPath") {
    if (kind === "skill") return bad;
    if (value === null || value === "") return { stored: value };
    if (pathRule(value)) return { answer: "path_refused" };
    return isJunk(value) ? bad : { stored: value };
  }
  if (field === "repositoryRoot") return value !== null && bytes(value) > limit("pathBytes") ? bad : { stored: value };
  if (field === "note") return characters("noteCharacters") ? { stored: value } : bad;
  const name = value!.trim();
  return name === "" || [...name].length > limit("nameCharacters") || /\p{Cc}/u.test(name) ? bad : { stored: name };
}

export const cliCodeHash = (key: Buffer, loginId: string, typed: string) =>
  createHmac("sha256", key).update(`lynxprompt cli code 1:${loginId}:${typed.replace(/[\s-]/g, "").toUpperCase()}`).digest("hex");

export type Finding = { path: string; line: number | null; fact: string };
const FACTS = readJson("findings.json");

export function findFacts(kind: string, files: ReadFile[]): Finding[] {
  const out: Finding[] = [];
  for (const { path, data, executable } of files) {
    const add = (fact: string, yes: boolean, line: number | null = null) => { if (yes) out.push({ path, line, fact }); };
    const content = text(data)?.replace(/^\ufeff/, "") ?? null;
    add("executable", executable);
    add("binary", content === null);
    add("secret_file_name", FACTS.secretNames.some((n: string) => new RegExp(n).test(path.toLowerCase())) && !new RegExp(FACTS.noSecretNames).test(path.toLowerCase()));
    add("script", FACTS.scriptEndings.some((e: string) => path.toLowerCase().endsWith(e)) || (content?.startsWith("#!") ?? false));
    if (content === null) continue;
    const has = (value: unknown, key: string) => typeof value === "object" && value !== null && key in value;
    let head: unknown;
    if (/\.md$/i.test(path) && new RegExp(FACTS.frontmatterStart).test(content)) {
      const [whole] = /^---\r?\n(?:---(?:\r?\n|$)|[\s\S]*?\n---(?:\r?\n|$))/.exec(content) ?? [];
      let good = whole !== undefined && !/\r(?!\n)/.test(whole);
      try {
        head = whole && !/^---\r?\n---/.test(whole) ? frontmatter(whole) : null;
      } catch {
        good = false;
      }
      add("unclear_frontmatter", !good || has(head, "<<"));
    }
    add("hook", has(head, "hooks"));
    let servers: unknown[] = [];
    try {
      if (kind === "mcp") {
        const list = JSON.parse(content).mcpServers;
        // YAML takes this JSON too, and its parser refuses a key that stands twice
        YAML.parse(content);
        servers = typeof list === "object" && list !== null && !Array.isArray(list) ? Object.values(list) : [{ command: "unknown" }];
      }
    } catch {
      servers = [{ command: "unknown" }];
    }
    add("mcp_command", has(head, "mcpServers") || has(head, "mcp-servers") || servers.some((s) => has(s, "command")));
    const hidden = [...content.matchAll(new RegExp(FACTS.hiddenInText, "gu"))].map((m) => content.slice(0, m.index).split(/\r\n|\r|\n/).length);
    content.split(/\r\n|\r|\n/).forEach((l, i) => {
      add("shell_line", new RegExp(FACTS.shellLine).test(l), i + 1);
      add("hidden_character", hidden.includes(i + 1), i + 1);
      add("secret_like_text", FACTS.secretPatterns.some((p: string) => new RegExp(p).test(l)), i + 1);
    });
  }
  return out.sort((a, b) => byBytes(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || (a.fact < b.fact ? -1 : 1));
}

// ---- import

export const importId = (key: Buffer, what: string, source: string) =>
  createHmac("sha256", key).update(`lynxprompt import 1:${what}:${source}`).digest("hex").slice(0, 32);

export type StoredVersion = { id: string; version: number; text: string };
const IMPORT = readJson("migration/rules.json");

export function repairVersions(pointer: number, text_: string, stored: StoredVersion[], newId: (n: number) => string) {
  const numbers = stored.map((v) => v.version);
  if ([pointer, ...numbers].some((n) => n < 1 || n > IMPORT.versions.highestNumber) || new Set(numbers).size !== numbers.length) return { stop: "version_number" as const };
  const versions = [...stored].sort((a, b) => a.version - b.version).map((v): [string, number, string] => [v.id, v.version, v.text]);
  const newest = versions.at(-1);
  if (!newest || newest[2] !== text_) {
    const number = pointer > (newest?.[1] ?? 0) ? pointer : newest![1] + 1;
    versions.push([newId(number), number, text_]);
  }
  const current = versions.at(-1)![1];
  return { versions, current, pointerDiffers: pointer !== current };
}

/** ISO dates sort as text. */
export const addedVersionDate = (itemUpdatedAt: string, storedAt: string[]) => [itemUpdatedAt, ...storedAt].sort().at(-1)!;

const TYPES = readJson("migration/types.json").types;

function hasName(content: string): boolean {
  try {
    return typeof frontmatter(content)?.name === "string";
  } catch {
    return false;
  }
}

export function importedFile(type: string, content: string, oldPath: string | null, itemId: string) {
  const rule = TYPES[type];
  const path = oldPath || null;
  const safe = path === null || (pathRule(path) === null && !isJunk(path));
  const last = path?.split("/").at(-1);
  const folder = path !== null && safe ? path.split("/").slice(0, -1).join("/") : null;
  const data = (name: string) => new Map([[name, Buffer.from(content, "utf8")]]);
  const fits = safe && {
    instructions: () => true,
    skill: () => kindRule("skill", data("SKILL.md")) === null,
    agent: () => (path === null ? hasName(content) : last!.endsWith(".md")),
    mcp: () => path !== null && mayInstall("project", "mcp", path) && kindRule("mcp", data(last!)) === null,
  }[rule.kind as string]!();
  if (fits && rule.kind === "skill") return { kind: "skill", file: "SKILL.md", folder: null, fits };
  const usual: string = last && safe ? last : (rule.file ?? itemId + rule.ext);
  if (fits) return { kind: rule.kind as string, file: usual, folder, fits };

  const none = `${itemId}.txt`;
  // Without a path, only a name that no agent reads may stay: TOML would hide behind `.md`.
  if (path === null) return { kind: "instructions", file: rule.file ?? none, folder: null, fits };
  if (safe && rule.kind === "agent" && mayInstall("project", "instructions", path) && matchesPattern(".codex/agents/*.toml", path)) return { kind: "instructions", file: usual, folder, fits };
  const good = pathRule(last!) === null && !isJunk(last!) && ![last!, ...(folder ? [`${folder}/${last}`] : [])].some((p) => mayInstall("project", "instructions", p));
  return { kind: "instructions", file: good ? last! : none, folder: good ? folder : null, fits };
}

/** Where a client would put an imported item, or null when nobody knows. */
export function knownPlace(item: { kind: string; file: string; folder: string | null }, content: string): string | null {
  if (item.kind === "skill") return `.agents/skills/${frontmatter(content)!.name}/SKILL.md`;
  return item.folder === null ? null : [...item.folder.split("/").filter(Boolean), item.file].join("/");
}

export const staysPublic = (t: { visibility: string; isPublic: boolean; teamId: string | null; type: string }, fits: boolean, nameWasPublic: boolean) =>
  t.visibility === "PUBLIC" && t.isPublic && t.teamId === null && fits && nameWasPublic && TYPES[t.type].public === "may stay";

/** `publicPath` is what the last 4.x release shows to everyone for the old path. */
export const nameWasPublic = (type: string, publicPath: string | null, file: string, itemId: string) =>
  publicPath === null ? file === (TYPES[type].file ?? itemId + TYPES[type].ext) : publicPath.split("/").at(-1) === file;

type OldLogin = { userId: string | null; apiTokenId: string | null; token: string | null };
export function handoffs(logins: OldLogin[], tokens: { id: string; userId: string }[]) {
  const revoked = new Set<string>();
  let missing = 0;
  for (const login of logins.filter((l) => l.token !== null)) {
    const token = tokens.find((t) => t.id === login.apiTokenId);
    if (!token) missing++;
    else if (token.userId !== login.userId) return { stop: "handoff_owner_mismatch" as const };
    else revoked.add(token.id);
  }
  return { revoked: [...revoked], missing };
}

export function newAddresses(old: (string | null)[]): (string | null)[] {
  const tidy = old.map((a) => (a && a.trim().toLowerCase()) || null);
  return tidy.map((a) => (a !== null && tidy.filter((b) => b === a).length === 1 ? a : null));
}

type SignInConfig = { mail: boolean; providers: string[]; sso?: boolean };
export function signInResult(account: { mail: "unique" | "shared" | "blank" | null; providers: string[] }, source: SignInConfig, target: SignInConfig) {
  const linked = (c: SignInConfig) => account.providers.some((p) => c.providers.includes(p));
  if (!linked(source) && !(account.mail !== null && (source.mail || source.sso === true))) return "unreachable_before";
  return linked(target) || (account.mail === "unique" && target.mail) ? "ok" : "lost";
}
export const mayGoOn = (lost: number, accepted: number | null) => lost === 0 ? accepted === null || accepted === 0 : accepted === lost;

/** Whether a date, as PostgreSQL writes it, has a form in version 5. */
export const dateFits = (value: string) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(value) && !value.startsWith("0000");

type OldStore = { migrations: { name: string; finished: boolean }[]; tables: string[] };
type Sources = Record<string, OldStore | "absent" | "unreachable" | null>;
export function checkSource(stores: Sources, target: { rows: number; sameAs: string | null; locked: boolean }): string {
  if (target.locked) return "import_running";
  const tables = readJson("migration/tables.json").tables as Record<string, { schema: string }>;
  for (const [name, pinned] of Object.entries(IMPORT.source.migrations as Record<string, string[]>)) {
    const store = stores[name];
    if (store === "absent" && name !== "users") continue;
    if (store === null || typeof store === "string") return "source_unreachable";
    if (store.migrations.some((m) => !m.finished) || store.migrations.map((m) => m.name).sort().join() !== [...pinned].sort().join()) return "upgrade_first";
    const want = Object.keys(tables).filter((t) => tables[t].schema === name).sort().join();
    if (store.tables.filter((t) => t !== "_prisma_migrations").sort().join() !== want) return "unknown_schema";
  }
  return target.rows > 0 || target.sameAs !== null ? "target_not_empty" : "go";
}

/** One line of an export. JSON columns arrive as the text of `column::text`. */
export function exportRow(table: string, to: string, row: Record<string, unknown>, jsonColumns: string[]) {
  const fields = readJson("migration/tables.json").tables[table].fields as Record<string, { to: string | string[] }>;
  const mine = Object.keys(fields).filter((f) => [fields[f].to].flat().includes(to));
  return Object.fromEntries(mine.map((f) => [f, jsonColumns.includes(f) && row[f] !== null ? { jsonText: row[f] } : row[f]]));
}

// ---- tracking

export const oldChecksum = (content: string) => sha256(content.replace(/\r\n?/g, "\n").trim()).slice(0, 16);

export type OldEntry = { id: string; file: string; checksum: string; localChecksum?: string; variables?: Record<string, string> };
export type ServerItem = { id: string; kind: string; version: number; collectionId: string; updatedAt: string; file: string; text: string; moreFiles?: boolean };
export type Link = { id: string; kind: string; version: number; collectionId: string; updatedAt: string; targets: string[]; files: (FileEntry & { local?: string })[]; unconfirmed?: boolean; filled?: string[] };

export function moveEntry(entry: OldEntry, disk: string | null, server: ServerItem | null, conflictFile = false, linked?: Link, linkedDisk?: string | null) {
  const skill = server?.kind === "skill" ? (frontmatter(server.text).name as string) : undefined;
  const target = skill ? entry.file.replace(/\/SKILL\.md$/, "") : entry.file;
  const outcome = (() => {
    if (pathRule(entry.file) !== null) return "ignored";
    if (entry.id.startsWith("sys_")) return "retired";
    if (!server) return "gone";
    if (!mayInstall("project", server.kind, entry.file, skill)) return "no_place";
    if (conflictFile) return "settle";
    if (disk === null) return "missing";
    if (linked) {
      const recorded = linked.files[0].local ?? linked.files[0].sha256;
      const clean = linked.files.length === 1 && !server.moreFiles && !linked.filled && !entry.variables;
      return clean && typeof linkedDisk === "string" && sha256(linkedDisk) === recorded && sha256(disk) === recorded ? "place" : "choose";
    }
    const untouched = oldChecksum(disk) === (entry.localChecksum ?? entry.checksum);
    const serverSame = !server.moreFiles && oldChecksum(server.text) === entry.checksum;
    if (entry.variables ? untouched && serverSame : !server.moreFiles && oldChecksum(disk) === oldChecksum(server.text)) return "same";
    if (untouched) return "pull";
    if (entry.variables) return "choose";
    return serverSame ? "push" : "choose";
  })();
  if (outcome === "place") return { outcome, link: { ...linked!, targets: [...linked!.targets, target], unconfirmed: true } };
  if (outcome !== "same" && outcome !== "push") return { outcome, link: null };
  const keepLocal = outcome === "same" && disk !== server!.text;
  return {
    outcome,
    link: {
      id: server!.id, kind: server!.kind, version: server!.version, collectionId: server!.collectionId, updatedAt: server!.updatedAt, targets: [target],
      files: [{ path: server!.file, size: bytes(server!.text), sha256: sha256(server!.text), executable: false, ...(keepLocal ? { local: sha256(disk!) } : {}) }],
      unconfirmed: true,
      ...(entry.variables ? { filled: [target] } : {}),
    },
  };
}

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

/** The first rule of paths.json that a path breaks, or null. */
export function pathRule(path: string): string | null {
  const segments = path.split("/");
  const checks: [string, boolean][] = [
    ["path_not_utf8", !path.isWellFormed()],
    ["path_empty", path === ""],
    ["path_too_long", bytes(path) > limit("pathBytes")],
    ["path_control_character", /\p{Cc}/u.test(path)],
    ["path_hidden_character", /[\p{Cf}\u2028\u2029]/u.test(path)],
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

export const pathKey = (p: string) => p.normalize("NFD").toUpperCase().toLowerCase().normalize("NFC");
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

// ---- kinds

function text(data: Buffer): string | null {
  const value = data.toString("utf8");
  return Buffer.from(value, "utf8").equals(data) && !value.includes("\0") ? value : null;
}

/** The YAML between the first two `---` lines, or null when there is none. Throws when it is not YAML. */
function frontmatter(value: string): any {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(value);
  return match && YAML.parse(match[1]);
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

function holdsContent(method: number, packed: Buffer): boolean {
  if (method !== 8) return packed.length > 0;
  try {
    return inflateRawSync(packed, { maxOutputLength: 1 }).length > 0;
  } catch {
    return true;
  }
}

export type ReadFile = { path: string; data: Buffer; executable: boolean };

export function readZip(zip: Buffer, use: "create" | "edit", kind?: string): ReadFile[] {
  const refuse = (rule: string, path?: string) => new Refused("archive_refused", path === undefined ? { rule } : { rule, path });
  const end = zip.lastIndexOf(Buffer.from("504b0506", "hex"));
  if (end < 0 || end + 22 > zip.length) throw refuse("not_a_zip");
  const count = zip.readUInt16LE(end + 10);
  const start = zip.readUInt32LE(end + 16);
  if (count > limit("rawZipEntries")) {
    throw new Refused("limit_exceeded", { limit: "rawZipEntries", max: limit("rawZipEntries"), actual: count });
  }

  type Entry = { raw: Buffer; name: string; flags: number; method: number; crc: number; packed: number; size: number; mode: number; at: number; extra: Buffer };
  const entries: Entry[] = [];
  let pos = start;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || zip.readUInt32LE(pos) !== 0x02014b50) throw refuse("not_a_zip");
    const nameLength = zip.readUInt16LE(pos + 28);
    const extraLength = zip.readUInt16LE(pos + 30);
    const raw = zip.subarray(pos + 46, pos + 46 + nameLength);
    entries.push({
      raw, name: raw.toString("utf8"), flags: zip.readUInt16LE(pos + 8), method: zip.readUInt16LE(pos + 10), crc: zip.readUInt32LE(pos + 16),
      packed: zip.readUInt32LE(pos + 20), size: zip.readUInt32LE(pos + 24), mode: zip.readUInt32LE(pos + 38) >>> 16, at: zip.readUInt32LE(pos + 42),
      extra: zip.subarray(pos + 46 + nameLength, pos + 46 + nameLength + extraLength),
    });
    pos += 46 + nameLength + extraLength + zip.readUInt16LE(pos + 32);
  }
  if (pos !== end) throw refuse("not_a_zip");

  // Structure: every header in front of the data agrees with the directory,
  // and the entries fill the file from its first byte without overlapping.
  let next = 0;
  const data = new Map<Entry, Buffer>();
  for (const e of entries) {
    if (e.at !== next || zip.readUInt32LE(e.at) !== 0x04034b50) throw refuse("broken", ...(e.at !== next && next > 0 ? [e.name] : []));
    const nameLength = zip.readUInt16LE(e.at + 26);
    const from = e.at + 30 + nameLength + zip.readUInt16LE(e.at + 28);
    const sameName = zip.subarray(e.at + 30, e.at + 30 + nameLength).equals(e.raw);
    if (!sameName || zip.readUInt16LE(e.at + 6) !== e.flags || zip.readUInt16LE(e.at + 8) !== e.method) throw refuse("broken", e.name);
    if (e.extra.length > 9 && e.extra.readUInt16LE(0) === 0x7075 && !e.extra.subarray(9).equals(e.raw)) throw refuse("broken", e.name);
    data.set(e, zip.subarray(from, from + e.packed));
    if (e.name.endsWith("/") && (e.size > 0 || holdsContent(e.method, data.get(e)!))) throw refuse("broken", e.name);
    next = from + e.packed;
  }
  if (next !== start) throw refuse("broken");

  for (const e of entries) {
    const type = e.mode & 0o170000;
    if (e.flags & 1) throw refuse("encrypted", e.name);
    if (type === 0o120000) throw refuse("link", e.name);
    if (type !== 0 && type !== 0o100000 && !(type === 0o040000 && e.name.endsWith("/"))) throw refuse("special_file", e.name);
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

  let left = limit("unpackedBytesPerVersion");
  const out = files.map(({ e, path }) => {
    let content: Buffer;
    try {
      content = e.method === 8 ? inflateRawSync(data.get(e)!, { maxOutputLength: left + 1 }) : data.get(e)!;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_BUFFER_TOO_LARGE") throw refuse("broken", path);
      content = Buffer.alloc(left + 1);
    }
    left -= content.length;
    if (left < 0) {
      const max = limit("unpackedBytesPerVersion");
      throw new Refused("limit_exceeded", { limit: "unpackedBytesPerVersion", max, actual: max - left });
    }
    if (content.length !== e.size) throw refuse("size_mismatch", path);
    if (crc32(content) !== e.crc) throw refuse("broken", path);
    return { path, data: content, executable: (e.mode & 0o100) !== 0 };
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

export function matchesPattern(pattern: string, path: string, skill?: string): boolean {
  const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const source = pattern
    .split(/(<name>|\*\*\/|\/\*\*$|\*)/)
    .map((part) => {
      if (part === "<name>") return escape(skill ?? "\0");
      if (part === "**/") return "(?:(?!\\.|node_modules/)[^/]+/)*";
      if (part === "/**") return "/.+";
      if (part === "*") return "[^/]+";
      return escape(part);
    })
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

const GROUPS: InstallGroup[] = Object.values(readJson("install-paths.json").agents as Record<string, { groups: InstallGroup[] }>).flatMap((a) => a.groups);

export function mayInstall(where: "project" | "user", kind: string, path: string, skill?: string): boolean {
  const relative = path.replace(/^(~|%APPDATA%)\//, "");
  if (pathRule(relative) !== null || isJunk(relative)) return false;
  if (where === "user" && relative === path) return false;
  if (skill !== undefined && !new RegExp(KINDS.skillName).test(skill)) return false;
  if (path.startsWith("~/.claude/skills/synced/")) return false;
  return GROUPS.filter((g) => g.kind === kind && !(where === "user" && kind === "mcp")).some((g) =>
    (where === "project" ? g.project : [...g.user, ...(g.userOnWindows ?? [])]).some((p) => matchesPattern(p, path, skill))
  );
}

// ---- import

export const importId = (key: Buffer, what: string, source: string) =>
  createHmac("sha256", key).update(`lynxprompt import 1:${what}:${source}`).digest("hex").slice(0, 32);

export type StoredVersion = { id: string; version: number; text: string };

export function repairVersions(pointer: number, text_: string, stored: StoredVersion[], newId: (n: number) => string) {
  const numbers = stored.map((v) => v.version);
  if (pointer < 1 || numbers.some((n) => n < 1) || new Set(numbers).size !== numbers.length) return { stop: "version_number" as const };
  const versions = [...stored].sort((a, b) => a.version - b.version).map((v): [string, number, string] => [v.id, v.version, v.text]);
  const newest = versions.at(-1);
  if (!newest || newest[2] !== text_) {
    const number = pointer > (newest?.[1] ?? 0) ? pointer : newest![1] + 1;
    versions.push([newId(number), number, text_]);
  }
  const current = versions.at(-1)![1];
  return { versions, current, pointerDiffers: pointer !== current };
}

const TYPES = readJson("migration/types.json").types;

export function importedFile(type: string, content: string, oldPath: string | null, itemId: string) {
  const safe = oldPath !== null && pathRule(oldPath) === null;
  const rule = TYPES[type];
  const segments = safe ? oldPath.split("/") : [];
  const file: string = rule.kind === "skill" ? "SKILL.md" : (segments.at(-1) ?? rule.file ?? itemId + rule.ext);
  const data = new Map([[file, Buffer.from(content, "utf8")]]);
  const fits = rule.kind === "instructions" || (rule.kind === "agent" ? file.endsWith(".md") : kindRule(rule.kind, data) === null);
  const kind: string = fits ? rule.kind : "instructions";
  const folder = safe && rule.kind !== "skill" ? segments.slice(0, -1).join("/") : null;
  return { kind, file, fits, folder };
}

export const staysPublic = (t: { visibility: string; isPublic: boolean; teamId: string | null; type: string }, fits: boolean) =>
  t.visibility === "PUBLIC" && t.isPublic && t.teamId === null && fits && TYPES[t.type].public === "may stay";

// ---- tracking

export const oldChecksum = (content: string) => sha256(content.replace(/\r\n?/g, "\n").trim()).slice(0, 16);

export type OldEntry = { id: string; file: string; checksum: string; localChecksum?: string; variables?: Record<string, string> };
export type ServerItem = { id: string; kind: string; version: number; file: string; text: string; moreFiles?: boolean };
export type Link = { id: string; kind: string; version: number; targets: string[]; files: (FileEntry & { local?: string })[]; unconfirmed?: boolean; filled?: boolean };

export function moveEntry(entry: OldEntry, disk: string | null, server: ServerItem | null, conflictFile = false, linked?: Link) {
  const skill = server?.kind === "skill" ? (frontmatter(server.text).name as string) : undefined;
  const target = skill ? entry.file.replace(/\/SKILL\.md$/, "") : entry.file;
  const outcome = (() => {
    if (pathRule(entry.file) !== null) return "ignored";
    if (entry.id.startsWith("sys_")) return "retired";
    if (!server) return "gone";
    if (!mayInstall("project", server.kind, entry.file, skill)) return "no_place";
    if (conflictFile) return "settle";
    if (disk === null) return "missing";
    if (linked) return linked.files.length === 1 && sha256(disk) === (linked.files[0].local ?? linked.files[0].sha256) ? "place" : "choose";
    const untouched = oldChecksum(disk) === (entry.localChecksum ?? entry.checksum);
    const serverSame = !server.moreFiles && oldChecksum(server.text) === entry.checksum;
    if (entry.variables ? untouched && serverSame : !server.moreFiles && oldChecksum(disk) === oldChecksum(server.text)) return "same";
    if (untouched) return "pull";
    if (entry.variables) return "choose";
    return serverSame ? "push" : "choose";
  })();
  if (outcome === "place") return { outcome, link: { ...linked!, targets: [...linked!.targets, target] } };
  if (outcome !== "same" && outcome !== "push") return { outcome, link: null };
  const keepLocal = outcome === "same" && disk !== server!.text;
  return {
    outcome,
    link: {
      id: server!.id, kind: server!.kind, version: server!.version, targets: [target],
      files: [{ path: server!.file, size: bytes(server!.text), sha256: sha256(server!.text), executable: false, ...(keepLocal ? { local: sha256(disk!) } : {}) }],
      unconfirmed: true,
      ...(entry.variables ? { filled: true } : {}),
    },
  };
}

import { pipeline } from "node:stream";
import { crc32, createDeflateRaw, deflateRawSync, inflateRawSync } from "node:zlib";
import { LIMITS, type Limit } from "./limits";
import { byBytes, checkSet, decodeUtf8, isJunk, pathRule, type FileContent, type PathProblem } from "./paths";
import { Refused } from "./refused";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const DESCRIPTOR = 0x08074b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
/** "Look in the ZIP64 record." */
const ONES = 0xffffffff;

const refuse = (rule: string, path?: string) => new Refused("archive_refused", path === undefined ? { rule } : { rule, path });
const overLimit = (limit: Limit, actual: number, path?: string) =>
  new Refused("limit_exceeded", { limit, max: LIMITS[limit], actual, ...(path === undefined ? {} : { path }) });

type Header = {
  raw: Buffer; name: string; flags: number; method: number; crc: number; packed: number; size: number;
  mode: number; dos: number; at: number; extra: Buffer;
};
type Field = { id: number; data: Buffer };

/** The extra fields of a header. Null when they do not fill it exactly, or when two ZIP64 fields could disagree. */
function fieldsOf(extra: Buffer): Field[] | null {
  const out: Field[] = [];
  for (let at = 0; at < extra.length; ) {
    if (at + 4 > extra.length) return null;
    const end = at + 4 + extra.readUInt16LE(at + 2);
    if (end > extra.length) return null;
    out.push({ id: extra.readUInt16LE(at), data: extra.subarray(at + 4, end) });
    at = end;
  }
  return out.filter((f) => f.id === 1).length > 1 ? null : out;
}

/** Each value that is all ones stands in the ZIP64 field, in this order. */
function widen(extra: Buffer, values: number[]): number[] {
  const field = fieldsOf(extra)?.find((f) => f.id === 1)?.data;
  let at = 0;
  return values.map((v) => {
    if (v !== ONES || !field || at + 8 > field.length) return v;
    at += 8;
    return Number(field.readBigUInt64LE(at - 8));
  });
}

/** The directory of a zip and where it starts. Nothing in it is trusted yet. */
function readDirectory(zip: Buffer, maxEntries: number): { entries: Header[]; start: number } {
  // The last mark in the file, or none: with a second one in the comment, other readers would open another zip
  const end = zip.lastIndexOf(u32(END));
  if (end < 0 || end + 22 > zip.length || end + 22 + zip.readUInt16LE(end + 20) !== zip.length) throw refuse("not_a_zip");
  let [disk, startDisk, here, count] = [4, 6, 8, 10].map((at) => zip.readUInt16LE(end + at));
  let [length, start] = [12, 16].map((at) => zip.readUInt32LE(end + at));
  let directoryEnd = end;
  if (end >= 76 && zip.readUInt32LE(end - 20) === LOCATOR64) {
    directoryEnd = end - 76;
    if (Number(zip.readBigUInt64LE(end - 12)) !== directoryEnd || zip.readBigUInt64LE(directoryEnd + 4) !== 44n || zip.readUInt32LE(directoryEnd) !== END64 || zip.readUInt32LE(end - 16) !== 0 || zip.readUInt32LE(end - 4) > 1) throw refuse("not_a_zip");
    const wide = [
      ...[16, 20].map((at) => zip.readUInt32LE(directoryEnd + at)),
      ...[24, 32, 40, 48].map((at) => Number(zip.readBigUInt64LE(directoryEnd + at))),
    ];
    // What the end record says itself has to be the same
    if ([disk, startDisk, here, count, length, start].some((v, i) => v !== (i < 4 ? 0xffff : ONES) && v !== wide[i])) throw refuse("not_a_zip");
    [disk, startDisk, here, count, length, start] = wide;
  }
  if (disk !== 0 || startDisk !== 0 || here !== count) throw refuse("not_a_zip");
  if (count > maxEntries) throw overLimit("rawZipEntries", count);
  if (start + length !== directoryEnd) throw refuse("not_a_zip");

  const entries: Header[] = [];
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > directoryEnd || zip.readUInt32LE(at) !== CENTRAL) throw refuse("not_a_zip");
    const [nameLength, extraLength, commentLength, entryDisk] = [28, 30, 32, 34].map((o) => zip.readUInt16LE(at + o));
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > directoryEnd || entryDisk !== 0) throw refuse("not_a_zip");
    const raw = zip.subarray(at + 46, at + 46 + nameLength);
    const extra = zip.subarray(at + 46 + nameLength, next - commentLength);
    const [size, packed, offset] = widen(extra, [24, 20, 42].map((o) => zip.readUInt32LE(at + o)));
    entries.push({
      raw, name: raw.toString("utf8"), flags: zip.readUInt16LE(at + 8), method: zip.readUInt16LE(at + 10), crc: zip.readUInt32LE(at + 16),
      packed, size, dos: zip.readUInt16LE(at + 38), mode: zip.readUInt16LE(at + 40), at: offset, extra,
    });
    at = next;
  }
  if (at !== directoryEnd) throw refuse("not_a_zip");
  return { entries, start };
}

/** At most `max` unpacked bytes, and how many packed bytes they took. Throws when the data does not unpack. */
function unpack(method: number, packed: Buffer, max: number): { data: Buffer; used: number } {
  if (method === 0) return { data: packed.subarray(0, max), used: packed.length };
  try {
    const { buffer, engine } = inflateRawSync(packed, { maxOutputLength: max, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    return { data: buffer, used: engine.bytesWritten };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_BUFFER_TOO_LARGE") throw error;
    return { data: Buffer.alloc(max), used: packed.length };
  }
}

function hasContent(method: number, packed: Buffer): boolean {
  if (method !== 8) return packed.length > 0;
  try {
    const { data, used } = unpack(method, packed, 1);
    return data.length > 0 || used !== packed.length;
  } catch {
    return true;
  }
}

/** The packed bytes of an entry, after both headers agree. Returns also where the next entry has to start. */
function readEntry(zip: Buffer, e: Header, limit: number): { packed: Buffer; next: number } {
  const wrong = refuse("broken", e.name);
  if (e.at + 30 > limit || zip.readUInt32LE(e.at) !== LOCAL) throw wrong;
  const nameEnd = e.at + 30 + zip.readUInt16LE(e.at + 26);
  const from = nameEnd + zip.readUInt16LE(e.at + 28);
  const to = from + e.packed;
  if (to > limit || !zip.subarray(e.at + 30, nameEnd).equals(e.raw)) throw wrong;
  if (zip.readUInt16LE(e.at + 6) !== e.flags || zip.readUInt16LE(e.at + 8) !== e.method) throw wrong;
  const extra = zip.subarray(nameEnd, from);
  for (const fields of [fieldsOf(e.extra), fieldsOf(extra)]) {
    if (!fields || fields.some((f) => f.id === 0x7075 && !f.data.subarray(5).equals(e.raw))) throw wrong;
  }
  const streamed = (e.flags & 8) !== 0;
  const [size, packed] = widen(extra, [22, 18].map((o) => zip.readUInt32LE(e.at + o)));
  const agrees = (value: number, real: number) => value === real || (streamed && (value === 0 || value === ONES));
  if (!agrees(zip.readUInt32LE(e.at + 14), e.crc) || !agrees(packed, e.packed) || !agrees(size, e.size)) throw wrong;
  const data = zip.subarray(from, to);
  if (e.name.endsWith("/") && (e.size > 0 || e.crc !== 0 || hasContent(e.method, data))) throw wrong;
  if (!streamed) return { packed: data, next: to };

  // `limit` is the start of the next entry here, so the descriptor fills the rest.
  const tail = zip.subarray(to, limit);
  const sums = tail.length % 8 === 0 && tail.length >= 16 && tail.readUInt32LE(0) === DESCRIPTOR ? tail.subarray(4) : tail;
  const matches =
    sums.length === 12 ? sums.readUInt32LE(4) === e.packed && sums.readUInt32LE(8) === e.size
    : sums.length === 20 ? Number(sums.readBigUInt64LE(4)) === e.packed && Number(sums.readBigUInt64LE(12)) === e.size
    : false;
  if (!matches || sums.readUInt32LE(0) !== e.crc) throw wrong;
  return { packed: data, next: limit };
}

/**
 * One entry of a zip whose structure is whole. `name` is null when it is not
 * UTF-8. `unpack` stops at `max` bytes and says so with null.
 */
export type ZipEntry = { name: string | null; shown: string; executable: boolean; unpack(max: number): Buffer | null };

/** Every entry, after the checks of archive.json that come before the paths. */
export function openZip(input: Uint8Array, maxEntries: number = LIMITS.rawZipEntries): ZipEntry[] {
  const zip = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const { entries, start } = readDirectory(zip, maxEntries);

  // The place of an entry can stand in its extra fields, so they come before the places
  for (const e of entries) if (!fieldsOf(e.extra)) throw refuse("broken", e.name);

  // The entries fill the file from its first byte to the directory.
  const data = new Map<Header, Buffer>();
  const inPlace = [...entries].sort((a, b) => a.at - b.at);
  let next = 0;
  inPlace.forEach((e, i) => {
    if (e.at !== next) throw refuse("broken", i === 0 ? undefined : e.name);
    const streamed = (e.flags & 8) !== 0;
    const entry = readEntry(zip, e, streamed ? Math.min(inPlace[i + 1]?.at ?? start, start) : start);
    data.set(e, entry.packed);
    next = entry.next;
  });
  if (next !== start) throw refuse("broken");

  for (const e of entries) {
    const type = e.mode & 0o170000;
    if (e.flags & 1) throw refuse("encrypted", e.name);
    if (type === 0o120000) throw refuse("link", e.name);
    const folder = type === 0o040000 || (e.dos & 0x10) !== 0;
    if (![0, 0o100000, 0o040000].includes(type) || (folder && !e.name.endsWith("/"))) throw refuse("special_file", e.name);
    if (e.method !== 0 && e.method !== 8) throw refuse("unsupported_method", e.name);
  }
  const seen = new Set<string>();
  for (const e of entries) {
    const bytes = e.raw.toString("latin1");
    if (seen.has(bytes)) throw refuse("duplicate_entry", e.name);
    seen.add(bytes);
  }

  return entries.map((e) => ({
    name: decodeUtf8(e.raw),
    shown: e.name,
    executable: (e.mode & 0o100) !== 0,
    unpack(max) {
      const packed = data.get(e)!;
      let got: { data: Buffer; used: number };
      try {
        got = unpack(e.method, packed, max + 1);
      } catch {
        throw refuse("broken", e.name);
      }
      if (got.data.length > max) return null;
      if (got.data.length !== e.size) throw refuse("size_mismatch", e.name);
      if (got.used !== packed.length || crc32(got.data) !== e.crc) throw refuse("broken", e.name);
      return got.data;
    },
  }));
}

/**
 * The files of an uploaded or downloaded zip, in manifest order. Everything of
 * archive.json is checked but the kind. `create` removes one common top folder.
 */
export function readZip(input: Uint8Array, use: "create" | "edit"): FileContent[] {
  const entries = openZip(input);
  const problems = entries.flatMap((e): PathProblem[] => {
    const rule = e.name === null ? "path_not_utf8" : pathRule(e.name.replace(/\/$/, ""));
    return rule ? [{ path: e.shown, rule }] : [];
  });
  if (problems.length) throw new Refused("path_refused", { paths: problems });

  const files = entries.filter((e) => !e.shown.endsWith("/"));
  const junk = files.map((e) => e.shown).filter(isJunk).sort(byBytes);
  if (junk.length) throw new Refused("junk_files", { paths: junk });
  if (files.length > LIMITS.filesPerVersion) throw overLimit("filesPerVersion", files.length);
  const top = /^[^/]+\//.exec(files[0]?.shown ?? "")?.[0];
  const cut = use === "create" && top && files.every((e) => e.shown.startsWith(top)) ? top.length : 0;
  checkSet(files.map((e) => e.shown.slice(cut)));

  let left = LIMITS.unpackedBytesPerVersion;
  return files
    .map((e) => {
      const path = e.shown.slice(cut);
      let data: Buffer | null;
      try {
        data = e.unpack(left);
      } catch (error) {
        throw error instanceof Refused ? refuse(error.details.rule as string, path) : error;
      }
      if (!data) throw overLimit("unpackedBytesPerVersion", LIMITS.unpackedBytesPerVersion + 1, path);
      left -= data.length;
      return { path, data, executable: e.executable };
    })
    .sort((a, b) => byBytes(a.path, b.path));
}

const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

/**
 * Makes a zip piece by piece, for one that is too large to hold in memory:
 * `file`, `stream` and `end` return the bytes that come next. ZIP64 when it is
 * needed. The caller answers for the paths.
 */
export class ZipWriter {
  /** 200 records in each, in a buffer of exactly their size. A small `Buffer` keeps a whole page of the pool of Node alive. */
  private directory: Uint8Array[] = [];
  private records: Buffer[] = [];
  private count = 0;
  private length = 0;
  private at = 0;

  private add(at: number, name: Buffer, head: Buffer, executable: boolean): void {
    const wide = at >= ONES;
    const extra = wide ? Buffer.concat([u16(1), u16(8), u64(at)]) : Buffer.alloc(0);
    const record = Buffer.concat([
      u32(CENTRAL), u16(0x314), head, u16(extra.length), u16(0), u16(0), u16(0),
      u32(((executable ? 0o100755 : 0o100644) << 16) >>> 0), u32(wide ? ONES : at), name, extra,
    ]);
    this.count++;
    this.length += record.length;
    this.records.push(record);
    if (this.records.length < 200) return;
    this.directory.push(new Uint8Array(Buffer.concat(this.records)));
    this.records = [];
  }

  file({ path, data, executable }: FileContent): Buffer {
    const name = Buffer.from(path, "utf8");
    const deflated = deflateRawSync(data);
    const [method, packed] = deflated.length < data.length ? [8, deflated] : [0, data];
    const head = headOf(name, 0x800, method, crc32(data), packed.length, data.length);
    this.add(this.at, name, head, executable);
    const local = Buffer.concat([u32(LOCAL), head, u16(0), name, packed]);
    this.at += local.length;
    return local;
  }

  /** The same for a file that comes in pieces, of less than 4 GB, and never an executable one. Take all of it before the next file. */
  async *stream(path: string, pieces: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
    const [name, start] = [Buffer.from(path, "utf8"), this.at];
    let [crc, packed, size] = [0, 0, 0];
    const next = (bytes: Buffer) => { this.at += bytes.length; return bytes; };
    // The sizes are not known yet, so they stand behind the data
    yield next(Buffer.concat([u32(LOCAL), headOf(name, 0x808, 8, 0, 0, 0), u16(0), name]));
    const deflate = createDeflateRaw();
    const measured = async function* () {
      for await (const piece of pieces) {
        crc = crc32(piece, crc);
        size += piece.length;
        yield piece;
      }
    };
    // What fails in here also ends the loop below
    pipeline(measured, deflate, () => {});
    for await (const bytes of deflate as AsyncIterable<Buffer>) {
      packed += bytes.length;
      yield next(bytes);
    }
    this.add(start, name, headOf(name, 0x808, 8, crc, packed, size), false);
    yield next(Buffer.concat([DESCRIPTOR, crc, packed, size].map(u32)));
  }

  /** Hands over the records of the directory so far, but for the last few. They come right before `endPieces`, for a directory that is too large for memory itself. */
  takeRecords(): Uint8Array[] {
    return this.directory.splice(0);
  }
  /** `end` in several buffers. */
  endPieces(): Uint8Array[] {
    // A number that reads like the mark of the end record would hide the real one
    const wide = this.count >= 0xffff || [this.at, this.length].some((n) => n >= ONES || n === END);
    const end64 = wide
      ? [
          u32(END64), u64(44), u16(45), u16(45), u32(0), u32(0), u64(this.count), u64(this.count), u64(this.length), u64(this.at),
          u32(LOCATOR64), u32(0), u64(this.at + this.length), u32(1),
        ]
      : [];
    const end = Buffer.concat([
      ...end64, u32(END), u16(0), u16(0), u16(wide ? 0xffff : this.count), u16(wide ? 0xffff : this.count),
      u32(wide ? ONES : this.length), u32(wide ? ONES : this.at), u16(0),
    ]);
    return [...this.directory, ...this.records, end];
  }
  end(): Buffer {
    return Buffer.concat(this.endPieces());
  }
}

/** What both headers of an entry share: version, flags, method, 1980-01-01 00:00, sums and the length of the name. */
const headOf = (name: Buffer, flags: number, method: number, crc: number, packed: number, size: number) =>
  Buffer.concat([u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(packed), u32(size), u16(name.length)]);

/** The zip that the server stores and sends: manifest order, fixed dates, no folders. */
export function writeZip(files: FileContent[]): Buffer {
  const zip = new ZipWriter();
  const parts = [...files].sort((a, b) => byBytes(a.path, b.path)).map((f) => zip.file(f));
  return Buffer.concat([...parts, zip.end()]);
}

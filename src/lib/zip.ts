import { decodeUtf8, type FileContent } from "../../packages/core/src/paths";
import { Refused } from "../../packages/core/src/refused";

// Zips in the browser. A dropped zip is taken apart here, shown, and sent as a
// new zip of exactly the files that were shown. The server reads that one with
// all the rules of spec/archive.json, so this reader only has to be bounded and
// to refuse what it would show wrongly.

/** What one drop may hold: a folder of many skills is larger than one item. */
export const MOST_ENTRIES = 5_000;
export const MOST_BYTES = 50_000_000;
export const MOST_DEPTH = 64;

/** What a drop may still bring. All its files and zips draw on one of these. */
export type Room = { entries: number; bytes: number };
export const room = (): Room => ({ entries: MOST_ENTRIES, bytes: MOST_BYTES });
export function take(left: Room, entries: number, bytes: number): void {
  if (entries > left.entries) throw new Refused("limit_exceeded", { limit: "entries", max: MOST_ENTRIES, actual: MOST_ENTRIES - left.entries + entries });
  if (bytes > left.bytes) throw new Refused("limit_exceeded", { limit: "bytes", max: MOST_BYTES, actual: MOST_BYTES - left.bytes + bytes });
  left.entries -= entries;
  left.bytes -= bytes;
}
/** Folders in folders cost time everywhere, and no item needs so many. */
export function checkDepth(path: string): void {
  let depth = 0;
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
    if (++depth > MOST_DEPTH) throw new Refused("limit_exceeded", { limit: "depth", max: MOST_DEPTH, actual: depth });
  }
}

const [LOCAL, CENTRAL, END, END64, LOCATOR64, ONES] = [0x04034b50, 0x02014b50, 0x06054b50, 0x06064b50, 0x07064b50, 0xffffffff];
const refuse = (rule: string, path?: string) => new Refused("archive_refused", path === undefined ? { rule } : { rule, path });

let table: Uint32Array | undefined;
export function crc32(data: Uint8Array): number {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
    return n;
  });
  let c = ~0;
  for (const byte of data) c = table[(c ^ byte) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Unpacks at most `size` bytes. One more is an error, however much would follow. */
async function inflate(packed: Uint8Array, size: number, path: string): Promise<Uint8Array> {
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > size) throw refuse("size_mismatch", path);
      out.set(value, at);
      at += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error instanceof Refused ? error : refuse("broken", path);
  }
  if (at !== size) throw refuse("size_mismatch", path);
  return out;
}

/** The files of a zip with their paths as they stand there. Folders are left out. */
export async function openZip(zip: Uint8Array, left = room()): Promise<FileContent[]> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);

  // The last mark has to close the file. Behind another one, a reader could find another zip
  let end = zip.length - 4;
  const lowest = Math.max(0, zip.length - 22 - 0xffff);
  while (end >= lowest && u32(end) !== END) end--;
  if (end < lowest || end + 22 > zip.length || end + 22 + u16(end + 20) !== zip.length) throw refuse("not_a_zip");
  let [count, at] = [u16(end + 10), u32(end + 16)];
  // Tools that write into a pipe make ZIP64 records for small zips too
  const u64 = (at: number) => Number(view.getBigUint64(at, true));
  if (count === 0xffff || at === ONES) {
    const record = end >= 76 && u32(end - 20) === LOCATOR64 ? u64(end - 12) : -1;
    if (record !== end - 76 || u32(record) !== END64) throw refuse("not_a_zip");
    [count, at] = [u64(record + 32), u64(record + 48)];
  } else if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count) throw refuse("not_a_zip");
  take(left, count, 0);

  const files: FileContent[] = [];
  const seen = new Set<string>();
  // Files that each have their own bytes are never larger packed than the zip. Without this, many of them could unpack the same bytes
  let bytesLeft = zip.length;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(at) !== CENTRAL) throw refuse("not_a_zip");
    const [flags, method, crc, nameLength, mode] = [u16(at + 8), u16(at + 10), u32(at + 16), u16(at + 28), u16(at + 40)];
    const entry = at;
    const next = at + 46 + nameLength + u16(at + 30) + u16(at + 32);
    if (next > end) throw refuse("not_a_zip");
    // Each of the three that is all ones stands in the ZIP64 field, in this order
    let wide = at + 46 + nameLength;
    while (wide + 4 <= next && u16(wide) !== 1) wide += 4 + u16(wide + 2);
    wide += 4;
    const [size, packed, start] = [24, 20, 42].map((o) => {
      const value = u32(at + o);
      if (value !== ONES || wide + 8 > next) return value;
      wide += 8;
      return u64(wide - 8);
    });
    const raw = zip.subarray(at + 46, at + 46 + nameLength);
    const path = decodeUtf8(raw);
    at = next;
    const shown = path ?? new TextDecoder().decode(raw);
    if (path === null) throw new Refused("path_refused", { paths: [{ path: shown, rule: "path_not_utf8" }] });
    if (flags & 1) throw refuse("encrypted", shown);
    const type = mode & 0o170000;
    if (type === 0o120000) throw refuse("link", shown);
    const folder = type === 0o040000 || (u16(entry + 38) & 0x10) !== 0;
    if (![0, 0o100000, 0o040000].includes(type) || (folder && !path.endsWith("/"))) throw refuse("special_file", shown);
    if (method !== 0 && method !== 8) throw refuse("unsupported_method", shown);
    if (seen.has(path)) throw refuse("duplicate_entry", shown);
    seen.add(path);
    checkDepth(path);
    if (path.endsWith("/")) continue;

    if (start + 30 > zip.length || u32(start) !== LOCAL) throw refuse("broken", shown);
    const from = start + 30 + u16(start + 26) + u16(start + 28);
    if (from + packed > zip.length) throw refuse("broken", shown);
    if ((bytesLeft -= packed) < 0) throw refuse("broken", shown);
    take(left, 0, size);
    const bytes = zip.subarray(from, from + packed);
    const data = method === 0 ? bytes.slice() : await inflate(bytes, size, shown);
    if (data.length !== size) throw refuse("size_mismatch", shown);
    if (crc32(data) !== crc) throw refuse("broken", shown);
    files.push({ path, data, executable: (mode & 0o100) !== 0 });
  }
  return files;
}

/** A plain zip for an upload. The limits of the server leave room for files that are not packed. */
export function makeZip(files: FileContent[]): Blob {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  for (const { path, data, executable } of files) {
    const name = new TextEncoder().encode(path);
    const head = new DataView(new ArrayBuffer(46));
    const put = (offset: number, bytes: 2 | 4, value: number) => (bytes === 2 ? head.setUint16(offset, value, true) : head.setUint32(offset, value, true));
    put(0, 4, CENTRAL);
    put(4, 2, 0x314);
    put(6, 2, 20);
    put(8, 2, 0x800);
    put(14, 2, 0x21);
    put(16, 4, crc32(data));
    put(20, 4, data.length);
    put(24, 4, data.length);
    put(28, 2, name.length);
    put(38, 4, ((executable ? 0o100755 : 0o100644) << 16) >>> 0);
    put(42, 4, at);
    // The header in front has the same 26 bytes, two bytes earlier
    const local = new Uint8Array(30);
    new DataView(local.buffer).setUint32(0, LOCAL, true);
    local.set(new Uint8Array(head.buffer, 6, 26), 4);
    local.set([0, 0], 28);
    parts.push(local, name, data);
    directory.push(new Uint8Array(head.buffer), name);
    at += 30 + name.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directory.reduce((sum, part) => sum + part.length, 0), true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...directory, new Uint8Array(end.buffer)] as BlobPart[], { type: "application/zip" });
}

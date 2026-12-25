// Builds the zips that archive.json describes, always the same way. The bad
// ones are never stored: a test builds them in memory from the recipe.
//
// Recipe:  { entries, prefixHex?, suffixHex?, comment?, cutBytes?, disk?,
//            entryCountClaim?, diskCountClaim?, reversedDirectory?, zip64?,
//            locatorDisk?, end64Size? }
//   suffixHex          bytes after the end record
//   disk               the disk number in the end record
//   entryCountClaim    another count in both count fields of the end record
//   diskCountClaim     another count for this disk only
//   reversedDirectory  the directory lists the entries from last to first
//   zip64              sizes, offsets and count stand in ZIP64 records only
//   locatorDisk        the disk number in the ZIP64 locator
//   end64Size          the size that the ZIP64 end record claims, 44 by default
// Entry:   { name | nameHex, times?, text? | hex? | repeat? | zip?, method?,
//            mode?, claimSize?, encrypted?, wrongCrc?, localName?,
//            unicodeName?, unicodeIn?, timestamp?, overlapsFirst?,
//            descriptor?, descriptorCrc?, localWrong?, packedTailHex?,
//            gapHex?, dosFolder?, zip64Twice?, extraTailHex? }
//   times         make this entry n times, with {n} in the name counting from 1
//   repeat        { byte, times }, for large content
//   zip           a recipe: the content is another zip
//   method        "store" (default) or "deflate"; "bzip2" only writes the number
//   mode          Unix mode in octal, "100644" by default
//   claimSize     the unpacked size written in both headers instead of the real one
//   localName     another name in the header in front of the data
//   unicodeName   another name in the Info-ZIP Unicode path field
//   unicodeIn     "both" (default), "local" or "central"
//   timestamp     a date field stands before the Unicode path field
//   overlapsFirst point at the data of the first entry
//   descriptor    12, 16, 20 or 24: a data descriptor of that many bytes
//                 follows the data, and the header in front of it holds zeros
//   descriptorCrc another checksum in the descriptor, as a number
//   localWrong    "crc", "packed" or "size": wrong in the front header only
//   packedTailHex bytes after the packed data, counted as packed
//   gapHex        bytes after the entry that nothing names
//   dosFolder     the folder bit of DOS, whatever the name and the mode say
//   zip64Twice    the ZIP64 field stands two times in the directory
//   extraTailHex  bytes after the last extra field, in both headers
import { Buffer } from "node:buffer";
import { crc32, deflateRawSync } from "node:zlib";

const METHODS = { store: 0, deflate: 8, bzip2: 12 };

function content(entry) {
  if (entry.zip) return buildZip(entry.zip);
  if (entry.repeat) return Buffer.alloc(entry.repeat.times, entry.repeat.byte);
  if (entry.hex !== undefined) return Buffer.from(entry.hex, "hex");
  return Buffer.from(entry.text ?? "", "utf8");
}

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const hex = (text) => Buffer.from(text ?? "", "hex");
const field = (id, data) => Buffer.concat([u16(id), u16(data.length), data]);
const unicodeField = (name, headerName) => field(0x7075, Buffer.concat([Buffer.from([1]), u32(crc32(headerName)), Buffer.from(name, "utf8")]));
const ONES = 0xffffffff;

/** @param {any} recipe @returns {Buffer} */
export function buildZip(recipe) {
  const entries = recipe.entries.flatMap((entry) =>
    entry.times
      ? Array.from({ length: entry.times }, (_, i) => ({ ...entry, name: entry.name.replace("{n}", String(i + 1)) }))
      : [entry]
  );
  const parts = [hex(recipe.prefixHex)];
  let offset = parts[0].length;
  const central = [];
  let first = -1;

  for (const entry of entries) {
    const name = entry.nameHex ? hex(entry.nameHex) : Buffer.from(entry.name, "utf8");
    const data = content(entry);
    const method = entry.method ?? "store";
    const packed = Buffer.concat([method === "deflate" ? deflateRawSync(data, { level: 9 }) : data, hex(entry.packedTailHex)]);
    const crc = entry.wrongCrc ? (crc32(data) ^ 1) >>> 0 : crc32(data);
    const size = entry.claimSize ?? data.length;
    // Bit 0: encrypted. Bit 3: a data descriptor follows. Bit 11: the name is UTF-8.
    const flags = (entry.encrypted ? 1 : 0) | (entry.descriptor ? 8 : 0) | (entry.nameHex ? 0 : 0x800);
    const extra = (where) => Buffer.concat([
      ...(entry.timestamp ? [field(0x5455, hex("0100000000"))] : []),
      ...(entry.unicodeName && [undefined, "both", where].includes(entry.unicodeIn) ? [unicodeField(entry.unicodeName, name)] : []),
      hex(entry.extraTailHex),
    ]);
    const header = (sums, nameLength, extraLength) => Buffer.concat([
      u16(recipe.zip64 || entry.descriptor > 16 ? 45 : 20), u16(flags), u16(METHODS[method]), u16(0), u16(0x21), // 1980-01-01
      ...sums.map(u32), u16(nameLength), u16(extraLength),
    ]);

    let at = offset;
    if (entry.overlapsFirst) {
      at = first;
    } else {
      const localName = entry.localName ? Buffer.from(entry.localName, "utf8") : name;
      const wrong = (what, value) => (entry.localWrong === what ? value + 1 : value);
      const sums = entry.descriptor ? [0, 0, 0] : [wrong("crc", crc), wrong("packed", packed.length), wrong("size", size)];
      const wide = entry.descriptor > 16 ? u64 : u32;
      const descriptor = entry.descriptor
        ? Buffer.concat([entry.descriptor % 8 ? Buffer.alloc(0) : hex("504b0708"), u32(entry.descriptorCrc ?? crc), wide(packed.length), wide(size)])
        : Buffer.alloc(0);
      const local = Buffer.concat([hex("504b0304"), header(sums, localName.length, extra("local").length), localName, extra("local"), packed, descriptor, hex(entry.gapHex)]);
      parts.push(local);
      offset += local.length;
    }
    if (first < 0) first = at;

    const wideField = recipe.zip64 ? field(1, Buffer.concat([u64(size), u64(packed.length), u64(at)])) : Buffer.alloc(0);
    const extras = Buffer.concat([wideField, ...(entry.zip64Twice ? [wideField] : []), extra("central")]);
    const mode = ((parseInt(entry.mode ?? "100644", 8) << 16) | (entry.dosFolder ? 0x10 : 0)) >>> 0;
    central.push(Buffer.concat([
      hex("504b01021403"), // made by Unix
      header(recipe.zip64 ? [crc, ONES, ONES] : [crc, packed.length, size], name.length, extras.length),
      u16(0), u16(0), u16(0), u32(mode), u32(recipe.zip64 ? ONES : at), name, extras,
    ]));
  }

  const directory = Buffer.concat(recipe.reversedDirectory ? central.reverse() : central);
  const count = recipe.entryCountClaim ?? entries.length;
  const comment = Buffer.from(recipe.comment ?? "", "utf8");
  const wideEnd = recipe.zip64
    ? [hex("504b0606"), u64(recipe.end64Size ?? 44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(directory.length), u64(offset),
       hex("504b0607"), u32(recipe.locatorDisk ?? 0), u64(offset + directory.length), u32(1)]
    : [];
  const end = [
    hex("504b0506"), u16(recipe.disk ?? 0), u16(recipe.disk ?? 0),
    u16(recipe.zip64 ? 0xffff : (recipe.diskCountClaim ?? count)), u16(recipe.zip64 ? 0xffff : count),
    u32(recipe.zip64 ? ONES : directory.length), u32(recipe.zip64 ? ONES : offset), u16(comment.length), comment,
  ];
  const zip = Buffer.concat([...parts, directory, ...wideEnd, ...end, hex(recipe.suffixHex)]);
  return recipe.cutBytes ? zip.subarray(0, zip.length - recipe.cutBytes) : zip;
}

// Builds the zips that archive.json describes, always the same way. The bad
// ones are never stored: a test builds them in memory from the recipe.
//
// Recipe:  { entries, prefixHex?, cutBytes?, entryCountClaim? }
// Entry:   { name | nameHex, times?, text? | hex? | repeat? | zip?, method?,
//            mode?, claimSize?, encrypted?, wrongCrc?, localName?,
//            unicodeName?, overlapsFirst? }
//   times         make this entry n times, with {n} in the name counting from 1
//   repeat        { byte, times }, for large content
//   zip           a recipe: the content is another zip
//   method        "store" (default) or "deflate"; "bzip2" only writes the number
//   mode          Unix mode in octal, "100644" by default
//   claimSize     the unpacked size written in both headers instead of the real one
//   localName     another name in the header in front of the data
//   unicodeName   another name in the Info-ZIP Unicode path field
//   overlapsFirst point at the data of the first entry
import { Buffer } from "node:buffer";
import { crc32, deflateRawSync } from "node:zlib";

const METHODS = { store: 0, deflate: 8, bzip2: 12 };

function content(entry) {
  if (entry.zip) return buildZip(entry.zip);
  if (entry.repeat) return Buffer.alloc(entry.repeat.times, entry.repeat.byte);
  if (entry.hex !== undefined) return Buffer.from(entry.hex, "hex");
  return Buffer.from(entry.text ?? "", "utf8");
}

function unicodeField(name, headerName) {
  const value = Buffer.from(name, "utf8");
  const field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + value.length, 2);
  field.writeUInt8(1, 4);
  field.writeUInt32LE(crc32(headerName), 5);
  return Buffer.concat([field, value]);
}

/** @param {any} recipe @returns {Buffer} */
export function buildZip(recipe) {
  const entries = recipe.entries.flatMap((entry) =>
    entry.times
      ? Array.from({ length: entry.times }, (_, i) => ({ ...entry, name: entry.name.replace("{n}", String(i + 1)) }))
      : [entry]
  );
  const parts = [Buffer.from(recipe.prefixHex ?? "", "hex")];
  let offset = parts[0].length;
  const central = [];
  let first = -1;

  for (const entry of entries) {
    const name = entry.nameHex ? Buffer.from(entry.nameHex, "hex") : Buffer.from(entry.name, "utf8");
    const data = content(entry);
    const method = entry.method ?? "store";
    const packed = method === "deflate" ? deflateRawSync(data, { level: 9 }) : data;
    const crc = entry.wrongCrc ? (crc32(data) ^ 1) >>> 0 : crc32(data);
    const size = entry.claimSize ?? data.length;
    // Bit 0: encrypted. Bit 11: the name is UTF-8.
    const flags = (entry.encrypted ? 1 : 0) | (entry.nameHex ? 0 : 0x800);
    const extra = entry.unicodeName ? unicodeField(entry.unicodeName, name) : Buffer.alloc(0);

    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(flags, 2);
    shared.writeUInt16LE(METHODS[method], 4);
    shared.writeUInt16LE(0, 6);
    shared.writeUInt16LE(0x21, 8); // 1980-01-01
    shared.writeUInt32LE(crc, 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(size, 18);
    shared.writeUInt16LE(name.length, 22);
    shared.writeUInt16LE(extra.length, 24);

    let at = offset;
    if (entry.overlapsFirst) {
      at = first;
    } else {
      const localName = entry.localName ? Buffer.from(entry.localName, "utf8") : name;
      const local = Buffer.concat([Buffer.from("504b0304", "hex"), shared]);
      local.writeUInt16LE(localName.length, 26);
      parts.push(local, localName, extra, packed);
      offset += local.length + localName.length + extra.length + packed.length;
    }
    if (first < 0) first = at;

    const head = Buffer.from("504b01021403", "hex"); // made by Unix
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE((parseInt(entry.mode ?? "100644", 8) << 16) >>> 0, 6);
    tail.writeUInt32LE(at, 10);
    central.push(head, shared, tail, name, extra);
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("504b0506", 0, "hex");
  end.writeUInt16LE(recipe.entryCountClaim ?? entries.length, 8);
  end.writeUInt16LE(recipe.entryCountClaim ?? entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...parts, directory, end]);
  return recipe.cutBytes ? zip.subarray(0, zip.length - recipe.cutBytes) : zip;
}

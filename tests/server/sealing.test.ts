// @vitest-environment node
import { describe, expect, it } from "vitest";
import spec from "../../spec/sealing.json";
import database from "../../spec/database.json";
import { cliCodeHash, cliCodeMatches, KeyError, keyId, open, readKeys, seal, SealError, SEALED_COLUMNS, type Keys, type SealedColumn } from "@/server/sealing";

const key = (name: string) => Buffer.from(spec.testKeys[name as "one" | "two"].hex, "hex");
const REAL = "a".repeat(64);
const OTHER = "b".repeat(64);
const at = (bound: string): [SealedColumn, string] => {
  const [table, column, row] = bound.split(":");
  return [`${table}.${column}` as SealedColumn, row];
};

describe("sealed values", () => {
  it("opens every vector, with the key as current and as previous one", () => {
    for (const v of spec.vectors) {
      const other = key(v.key === "one" ? "two" : "one");
      for (const keys of [{ current: key(v.key) }, { current: other, previous: key(v.key) }]) {
        expect(open(keys, ...at(v.boundData), Buffer.from(v.sealedHex, "hex")).toString("utf8"), v.name).toBe(v.plainText);
      }
    }
  });

  it.each(spec.mustNotOpen.map((c) => [c.name, c] as const))("does not open %s", (_name, c) => {
    const [column, row] = at(c.boundData);
    const attempt = () => open({ current: key(c.keys[0]) }, column, row, Buffer.from(c.sealedHex, "hex"));
    expect(attempt).toThrow(SealError);
    expect(attempt).toThrow(`sealed value does not open: ${column} ${row}`);
  });

  it("seals text and bytes with the current key, a new nonce and the documented overhead", () => {
    const keys: Keys = { current: key("one"), previous: key("two") };
    const all = ["", "Notes ✓", Buffer.from([0, 255, 1])].map((plain) => {
      const [a, b] = [seal(keys, "Version.note", "ver-1", plain), seal(keys, "Version.note", "ver-1", plain)];
      expect(a.length).toBe(Buffer.from(plain).length + spec.overheadBytes);
      expect(a.subarray(0, 9).toString("hex")).toBe(`01${spec.testKeys.one.keyIdHex}`);
      expect(a.subarray(9, 21).equals(b.subarray(9, 21))).toBe(false);
      expect(open(keys, "Version.note", "ver-1", a)).toEqual(Buffer.from(plain));
      expect(() => open(keys, "Version.note", "ver-2", a)).toThrow(SealError);
      expect(() => open(keys, "Version.archive", "ver-1", a)).toThrow(SealError);
      return a;
    });
    // The driver may hand out a view into a larger buffer
    const inside = Buffer.concat([Buffer.alloc(3), all[1], Buffer.alloc(3)]).subarray(3, 3 + all[1].length);
    expect(open(keys, "Version.note", "ver-1", new Uint8Array(inside.buffer, inside.byteOffset, inside.length)).toString("utf8")).toBe("Notes ✓");
  });

  it("knows the key ids and the sealed columns of the contract", () => {
    for (const k of Object.values(spec.testKeys)) expect(keyId(Buffer.from(k.hex, "hex")).toString("hex")).toBe(k.keyIdHex);
    const marked = Object.entries(database.tables).flatMap(([t, { columns }]) =>
      Object.entries(columns as Record<string, { sealed?: boolean }>).filter(([, c]) => c.sealed).map(([c]) => `${t}.${c}`));
    expect([...SEALED_COLUMNS].sort()).toEqual(marked.sort());
  });
});

describe("keys from the environment", () => {
  const { current, previous } = spec.environment;

  it("reads one or two keys", () => {
    expect(readKeys({ [current]: REAL })).toEqual({ current: Buffer.from(REAL, "hex"), previous: undefined });
    expect(readKeys({ [current]: REAL.toUpperCase(), [previous]: OTHER })).toEqual({ current: Buffer.from(REAL, "hex"), previous: Buffer.from(OTHER, "hex") });
    expect(readKeys({ [current]: REAL, [previous]: "" }).previous).toBeUndefined();
  });

  it.each([
    ["no key", {}],
    ["an empty key", { [current]: "" }],
    ["a short key", { [current]: "ab" }],
    ["a key that is no hex", { [current]: "g".repeat(64) }],
    ["a line end after the key", { [current]: `${REAL}\n` }],
    ["a test key", { [current]: spec.testKeys.one.hex }],
    ["a test key as the previous one", { [current]: REAL, [previous]: spec.testKeys.two.hex }],
    ["a malformed previous key", { [current]: REAL, [previous]: "x" }],
    ["the same key twice", { [current]: REAL, [previous]: REAL.toUpperCase() }],
  ])("refuses %s without showing it", (_name, env) => {
    let message = "";
    try {
      readKeys(env as Record<string, string>);
    } catch (error) {
      expect(error).toBeInstanceOf(KeyError);
      message = (error as Error).message;
    }
    expect(message).toContain("DATA_ENCRYPTION_KEY");
    for (const value of Object.values(env).filter((v) => v.length > 2)) expect(message.toLowerCase()).not.toContain(value.trim().toLowerCase());
  });
});

describe("the code of a login", () => {
  const { cliCode } = spec;
  const hash = cliCodeHash(key("one"), cliCode.loginId, "ABCDEFGH");

  it("has the hash of the contract, however it is typed", () => {
    for (const typed of cliCode.typed) expect(cliCodeHash(key(cliCode.key), cliCode.loginId, typed)).toBe(cliCode.codeHash);
  });

  it("matches under either key and for its own login only", () => {
    expect(cliCodeMatches({ current: key("one") }, cliCode.loginId, "abcd-efgh", hash)).toBe(true);
    expect(cliCodeMatches({ current: key("two"), previous: key("one") }, cliCode.loginId, "abcd-efgh", hash)).toBe(true);
    expect(cliCodeMatches({ current: key("two") }, cliCode.loginId, "abcd-efgh", hash)).toBe(false);
    expect(cliCodeMatches({ current: key("one") }, cliCode.loginId, "ABCDEFGJ", hash)).toBe(false);
    expect(cliCodeMatches({ current: key("one") }, "other", "ABCDEFGH", hash)).toBe(false);
    expect(cliCodeMatches({ current: key("one") }, cliCode.loginId, "ABCDEFGH", "")).toBe(false);
  });
});

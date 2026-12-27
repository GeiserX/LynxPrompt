import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import spec from "../../spec/sealing.json";

// spec/sealing.md: format (1 byte), key id (8), nonce (12), ciphertext, tag (16).
const FORMAT = 1;
const HEAD = 21;
const TAG = 16;

export type SealedColumn =
  | "Version.archive" | "Version.manifest" | "Version.note" | "Item.repositoryPath"
  | "Collection.repositoryRoot" | "CliSession.token" | "Instance.keyCheck";
export const SEALED_COLUMNS = spec.sealedColumns as SealedColumn[];

/** New values take `current`. Old ones may still need `previous`. */
export type Keys = { current: Buffer; previous?: Buffer };

/** The keys are not usable. The message has a line for each wrong variable. It names the variable and never its value. */
export class KeyError extends Error {
  name = "KeyError";
}

/** A stored value does not open. Names the place and nothing else. */
export class SealError extends Error {
  constructor(readonly column: SealedColumn, readonly rowId: string) {
    super(`sealed value does not open: ${column} ${rowId}`);
    this.name = "SealError";
  }
}

const TEST_KEYS = Object.values(spec.testKeys).map((k) => k.hex);

export function readKeys(env: Record<string, string | undefined> = process.env): Keys {
  const { current, previous } = spec.environment;
  const problem = (name: string): string | null => {
    const hex = env[name];
    if (!hex) return name === current ? `${name} is not set (openssl rand -hex 32)` : null;
    if (!/^[0-9a-f]{64}$/i.test(hex)) return `${name} is not 64 hex characters (openssl rand -hex 32)`;
    if (TEST_KEYS.includes(hex.toLowerCase())) return `${name} is a published test key`;
    if (name === previous && hex.toLowerCase() === env[current]?.toLowerCase()) return `${name} is the same key as ${current}`;
    return null;
  };
  const wrong = [current, previous].map(problem).filter((text) => text !== null);
  if (wrong.length) throw new KeyError(wrong.join("\n"));
  const key = (hex: string) => Buffer.from(hex, "hex");
  return { current: key(env[current]!), previous: env[previous] ? key(env[previous]) : undefined };
}

export const keyId = (key: Buffer) => createHmac("sha256", key).update(spec.keyIdLabel).digest().subarray(0, 8);

/** The first bytes of every value that `key` sealed. */
export const sealedPrefix = (key: Buffer) => Buffer.concat([Buffer.from([FORMAT]), keyId(key)]);

const boundData = (column: SealedColumn, rowId: string) => Buffer.from(`${column.replace(".", ":")}:${rowId}`, "utf8");

export function seal(keys: Keys, column: SealedColumn, rowId: string, plain: string | Uint8Array): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.current, nonce).setAAD(boundData(column, rowId));
  const body = [cipher.update(typeof plain === "string" ? Buffer.from(plain, "utf8") : plain), cipher.final()];
  return Buffer.concat([sealedPrefix(keys.current), nonce, ...body, cipher.getAuthTag()]);
}

export function open(keys: Keys, column: SealedColumn, rowId: string, sealed: Uint8Array): Buffer {
  const value = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  const key = [keys.current, keys.previous].find((k) => k && value.length >= HEAD + TAG && value.subarray(0, 9).equals(sealedPrefix(k)));
  if (!key) throw new SealError(column, rowId);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(9, HEAD), { authTagLength: TAG })
      .setAAD(boundData(column, rowId))
      .setAuthTag(value.subarray(-TAG));
    return Buffer.concat([decipher.update(value.subarray(HEAD, -TAG)), decipher.final()]);
  } catch {
    throw new SealError(column, rowId);
  }
}

/** `CliSession.codeHash`. The code may be typed in small letters, with spaces and hyphens. */
export const cliCodeHash = (key: Buffer, loginId: string, typed: string) =>
  createHmac("sha256", key).update(`lynxprompt cli code 1:${loginId}:${typed.replace(/[\s-]/g, "").toUpperCase()}`).digest("hex");

/** Whether the typed code is right, under either key and in constant time. */
export function cliCodeMatches(keys: Keys, loginId: string, typed: string, codeHash: string): boolean {
  const stored = Buffer.from(codeHash);
  return [keys.current, keys.previous].some((key) => {
    const hash = key && Buffer.from(cliCodeHash(key, loginId, typed));
    return hash !== undefined && hash.length === stored.length && timingSafeEqual(hash, stored);
  });
}

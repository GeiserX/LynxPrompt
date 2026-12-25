import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What one spool holds in memory. */
export const IN_MEMORY = 8_000_000;
const PIECE = 1_000_000;

/**
 * Bytes that come in, and later go out once in the same order. What is more than
 * `IN_MEMORY` waits in a temporary file. The file loses its name as soon as it is
 * open, so the system frees it when it is closed or when the process ends, however
 * that happens. It can hold paths of a person, so it is sealed with a key that
 * is nowhere but here.
 */
export class Spool {
  private waiting: Uint8Array[] = [];
  private size = 0;
  private file: FileHandle | undefined;
  private readonly secret = [randomBytes(32), randomBytes(16)] as const;
  private readonly seal = createCipheriv("aes-256-ctr", ...this.secret);

  async add(pieces: Uint8Array[]): Promise<void> {
    for (const piece of pieces) {
      this.waiting.push(piece);
      this.size += piece.length;
    }
    if (this.size <= IN_MEMORY) return;
    this.file ??= await withoutName();
    for (const piece of this.waiting) await this.file.appendFile(this.seal.update(piece));
    this.waiting = [];
    this.size = 0;
  }

  async *read(): AsyncGenerator<Uint8Array> {
    if (this.file) {
      const unseal = createDecipheriv("aes-256-ctr", ...this.secret);
      const buffer = Buffer.allocUnsafe(PIECE);
      for (let at = 0; ; ) {
        const { bytesRead } = await this.file.read(buffer, 0, PIECE, at);
        if (!bytesRead) break;
        at += bytesRead;
        yield unseal.update(buffer.subarray(0, bytesRead));
      }
    }
    yield* this.waiting;
  }

  /** Frees the file. Whoever makes a spool calls this at the end, also after an error. */
  async close(): Promise<void> {
    await this.file?.close();
  }
}

async function withoutName(): Promise<FileHandle> {
  const path = join(tmpdir(), `lynxprompt-${randomUUID()}`);
  const file = await open(path, "wx+", 0o600);
  try {
    await unlink(path);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

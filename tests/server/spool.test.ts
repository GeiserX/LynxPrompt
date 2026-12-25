// @vitest-environment node
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openZip, ZipWriter } from "../../packages/core/src";
import { IN_MEMORY, Spool } from "@/server/spool";
import { file } from "./world";

describe("the bytes of an export that wait for its end", () => {
  let folder: string;
  let spool: Spool;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "spool-"));
    vi.stubEnv("TMPDIR", folder);
    spool = new Spool();
  });
  afterEach(async () => {
    await spool.close();
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true });
  });
  const all = async () => {
    const out: Uint8Array[] = [];
    for await (const piece of spool.read()) out.push(piece);
    return Buffer.concat(out);
  };
  const inside = () => spool as unknown as { file?: { stat(): Promise<{ size: number }>; read(b: Buffer, o: number, n: number, at: number): Promise<unknown> }; size: number };

  it("come back in their order, from memory or from a file", async () => {
    expect((await all()).length).toBe(0);
    const pieces: Buffer[] = [];
    for (const [bytes, onDisk] of [[1000, 0], [IN_MEMORY - 1000, 0], [1, IN_MEMORY + 1], [3_333_333, IN_MEMORY + 1], [IN_MEMORY, 2 * IN_MEMORY + 3_333_334], [5, 2 * IN_MEMORY + 3_333_334]]) {
      pieces.push(randomBytes(bytes));
      await spool.add([pieces.at(-1)!]);
      expect((await inside().file?.stat())?.size ?? 0).toBe(onDisk);
      expect(inside().size).toBeLessThanOrEqual(IN_MEMORY);
    }
    expect((await all()).equals(Buffer.concat(pieces))).toBe(true);
  });

  it("have no name in the folder, and nobody can read them in the file", async () => {
    await spool.add([Buffer.from("private/plan.md ".repeat(IN_MEMORY / 16 + 1))]);
    expect(readdirSync(folder)).toEqual([]);
    const raw = Buffer.alloc(100_000);
    await inside().file!.read(raw, 0, raw.length, 0);
    expect(raw.includes("private")).toBe(false);
    expect(raw.equals(Buffer.alloc(raw.length))).toBe(false);
  });

  it("make a whole zip with the writer, which keeps only the last few records", async () => {
    const zip = new ZipWriter();
    const parts: Uint8Array[] = [];
    for (let i = 0; i < 12_050; i++) {
      parts.push(zip.file(file(`${i}/${"long name/".repeat(90)}`.slice(0, -1), "")));
      if (i % 100 === 0) await spool.add(zip.takeRecords());
    }
    const kept = zip.endPieces();
    expect(kept.reduce((sum, piece) => sum + piece.length, 0)).toBeLessThan(400_000);
    expect((await inside().file!.stat()).size).toBeGreaterThan(IN_MEMORY);
    const entries = openZip(Buffer.concat([...parts, await all(), ...kept]), Infinity);
    expect(entries.map((e) => e.shown.split("/")[0])).toEqual(Array.from({ length: 12_050 }, (_, i) => `${i}`));
  });
});

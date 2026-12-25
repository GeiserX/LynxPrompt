// @vitest-environment node
import fs, { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { writeExports } from "@/server/import/files";
import type { Plan } from "@/server/import/plan";

const synced = vi.hoisted(() => ({ open: new Map<number, string>(), paths: new Set<string>() }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  const openSync = (...args: Parameters<typeof real.openSync>) => {
    const file = real.openSync(...args);
    synced.open.set(file, String(args[0]));
    return file;
  };
  const fsyncSync = (file: number) => {
    real.fsyncSync(file);
    synced.paths.add(synced.open.get(file)!);
  };
  return { ...real, openSync, fsyncSync, default: { ...real, openSync, fsyncSync } };
});

const root = mkdtempSync(join(tmpdir(), "import-files-"));
afterAll(() => rmSync(root, { recursive: true }));

const plan = { owners: new Map([["u1", {}]]), operator: {}, ids: {} } as unknown as Plan;

it("has every export file and every new folder on the disk before the database says that it is ready", () => {
  const folder = join(root, "a", "b");
  writeExports(folder, plan, []);
  const files = ["owners/u1.zip", "operator.zip", "ids.json"].map((f) => join(folder, f));
  // In this order: a folder that is synced before its last file does not hold the name of that file for sure
  expect([...synced.paths]).toEqual([...files, join(folder, "owners"), folder, dirname(folder), root]);
});

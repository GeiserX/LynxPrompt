import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import database from "../../../spec/database.json";
import sealing from "../../../spec/sealing.json";
import { manifestOf, manifestText, openZip, writeZip, type FileContent } from "../../../packages/core/src";
import { lockTarget } from "../instance";
import { open, seal, SEALED_COLUMNS, type Keys, type SealedColumn } from "../sealing";
import { checkExportFolder, compareExports, readUploads, writeExports } from "./files";
import { makePlan, type NewRow, type NewVersion, type Plan } from "./plan";
import { ImportStop } from "./rules";
import type { ImportSettings } from "./settings";
import { connect, readSource } from "./source";

type Table = keyof typeof database.tables;
const TABLES = Object.keys(database.tables) as Table[];
const isSealed = (table: string, column: string) => SEALED_COLUMNS.includes(`${table}.${column}` as SealedColumn);

const fileOf = (v: NewVersion): FileContent => ({ path: v.path, data: Buffer.from(v.text, "utf8"), executable: false });
const manifestFor = (v: NewVersion) => manifestText(manifestOf([fileOf(v)]));
const versionRow = ({ id, itemId, number, note, createdAt, text }: NewVersion): NewRow => ({ id, itemId, number, size: Buffer.byteLength(text), fileCount: 1, note, createdAt });
const instanceRow = (plan: Plan, signupOpen: boolean): NewRow => ({
  id: sealing.keyCheck.rowId, keyCheck: sealing.keyCheck.plainText, signupOpen, startedAs: "import", readyAt: null, importReport: plan.report,
});

/** Every row in one transaction, without `readyAt`. */
async function writeDatabase(db: pg.Client, plan: Plan, keys: Keys, signupOpen: boolean): Promise<void> {
  const insert = async (table: Table, row: NewRow) => {
    const columns = Object.keys(row);
    const values = columns.map((c) => (isSealed(table, c) && row[c] !== null ? seal(keys, `${table}.${c}` as SealedColumn, row.id, row[c] as string | Buffer) : row[c]));
    await db.query(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join()}) VALUES (${columns.map((_, i) => `$${i + 1}`).join()})`, values);
  };
  await db.query("BEGIN");
  await insert("Instance", instanceRow(plan, signupOpen));
  for (const table of ["User", "Account", "Collection", "Item", "ApiToken"] as const) for (const row of plan.rows[table]) await insert(table, row);
  for (const v of plan.versions) await insert("Version", { ...versionRow(v), archive: writeZip([fileOf(v)]), manifest: manifestFor(v) });
  await db.query("COMMIT");
}

/** The rows that differ, as `<Table> <id>`: missing, extra or with another value in any column. */
export async function compareDatabase(db: pg.Client, plan: Plan, keys: Keys, signupOpen: boolean): Promise<string[]> {
  const wrong: string[] = [];
  const versions = new Map(plan.versions.map((v) => [v.id, v]));
  const expected: Partial<Record<Table, NewRow[]>> = {
    ...plan.rows,
    Version: plan.versions.map((v) => ({ ...versionRow(v), manifest: manifestFor(v), archive: true })),
    Instance: [instanceRow(plan, signupOpen)],
  };

  /** The one file with its exact bytes. The bytes of the zip around it do not count. */
  const holdsFile = (zip: Buffer, version: NewVersion | undefined) => {
    const want = version && fileOf(version);
    const files = openZip(zip);
    if (!want || files.length !== 1 || files[0].name !== want.path || files[0].executable !== want.executable) return false;
    return files[0].unpack(want.data.length)?.equals(want.data) ?? false;
  };
  const plainRow = (table: Table, row: NewRow): NewRow =>
    Object.fromEntries(
      Object.entries(row).map(([c, value]) => {
        if (value instanceof Date) return [c, value.toISOString()];
        if (value === null || !isSealed(table, c)) return [c, value];
        const plain = open(keys, `${table}.${c}` as SealedColumn, row.id, value as Buffer);
        return [c, c === "archive" ? holdsFile(plain, versions.get(row.id)) : plain.toString("utf8")];
      })
    ) as NewRow;

  for (const table of TABLES) {
    const want = new Map((expected[table] ?? []).map((row) => [row.id, row]));
    const { rows } = await db.query(`SELECT * FROM "${table}"`);
    for (const row of rows) {
      let equal = false;
      try {
        equal = isDeepStrictEqual(plainRow(table, row), want.get(row.id));
      } catch {
        // It does not open, or it holds no zip
      }
      if (!equal) wrong.push(`${table} ${row.id ?? "?"}`);
      want.delete(row.id);
    }
    wrong.push(...[...want.keys()].map((id) => `${table} ${id}`));
  }
  return wrong;
}

export type ImportStep = "planned" | "exported" | "written";

/**
 * The import of spec/migration.md: check, plan, write the exports, write the
 * database, compare both, and set `readyAt` last. `onStep` runs after each
 * step, so that a test can interrupt the run or change what was written.
 */
export async function runImport(settings: ImportSettings, keys: Keys, onStep: (step: ImportStep) => Promise<void> = async () => {}): Promise<Plan["report"]> {
  checkExportFolder(settings.exportFolder);
  const target = await connect(settings.target);
  try {
    if (!(await lockTarget(target))) throw new ImportStop("import_running", "Another import holds the lock of the new database.");
    const plan = makePlan(await readSource(settings.sources, target), keys.current, settings);
    const uploads = readUploads(settings.uploads);
    await onStep("planned");
    writeExports(settings.exportFolder, plan, uploads);
    await onStep("exported");
    await writeDatabase(target, plan, keys, settings.signupOpen);
    await onStep("written");

    const wrong = [...compareExports(settings.exportFolder, plan, uploads), ...(await compareDatabase(target, plan, keys, settings.signupOpen))];
    if (wrong.length) throw new ImportStop("comparison_failed", "What was written differs from what the rules give.", wrong);
    await target.query(`UPDATE "Instance" SET "readyAt" = now()`);
    return plan.report;
  } finally {
    await target.end().catch(() => {});
  }
}

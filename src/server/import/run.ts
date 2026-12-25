import type pg from "pg";
import database from "../../../spec/database.json";
import sealing from "../../../spec/sealing.json";
import { manifestOf, manifestText, writeZip, type FileContent } from "../../../packages/core/src";
import { lockTarget } from "../instance";
import { seal, SEALED_COLUMNS, type Keys, type SealedColumn } from "../sealing";
import { checkExportFolder, readUploads, writeExports, type Upload } from "./files";
import { makePlan, type NewRow, type NewVersion, type Plan } from "./plan";
import { ImportStop } from "./rules";
import type { ImportSettings } from "./settings";
import { connectOwner, readSource } from "./source";
import { verifyImport } from "./verify";

type Table = keyof typeof database.tables;
const isSealed = (table: string, column: string) => SEALED_COLUMNS.includes(`${table}.${column}` as SealedColumn);

const fileOf = (v: NewVersion): FileContent => ({ path: v.path, data: Buffer.from(v.text, "utf8"), executable: false });
const manifestFor = (v: NewVersion) => manifestText(manifestOf([fileOf(v)]));
const versionRow = ({ id, itemId, number, size, note, createdAt }: NewVersion): NewRow => ({ id, itemId, number, size, fileCount: 1, note, createdAt });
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

export type ImportStep = "planned" | "exported" | "written";

/**
 * The import of spec/migration.md: check, plan, write the exports, write the
 * database, compare both, and set `readyAt` last. The comparison reads the copy
 * again and has rules of its own: see verify.ts. `onStep` runs after each
 * step, so that a test can interrupt the run or change what was written.
 * `prepare` makes the tables and the login of the server. It takes the checks, and
 * leaves the database and the login as they were when one of them stops the run.
 */
export async function runImport(
  settings: ImportSettings,
  keys: Keys,
  onStep: (step: ImportStep) => Promise<void> = async () => {},
  prepare: (target: pg.Client, checks: () => Promise<void>) => Promise<unknown> = (_, checks) => checks()
): Promise<Plan["report"]> {
  checkExportFolder(settings.exportFolder, settings.uploads);
  const target = await connectOwner(settings.target, settings.tls);
  try {
    if (!(await lockTarget(target))) throw new ImportStop("import_running", "Another import holds the lock of the new database.");
    let plan!: Plan;
    let uploads!: Upload[];
    await prepare(target, async () => {
      plan = makePlan(await readSource(settings.sources, target), keys.current, settings);
      uploads = readUploads(settings.uploads);
    });
    await onStep("planned");
    writeExports(settings.exportFolder, plan, uploads);
    await onStep("exported");
    await writeDatabase(target, plan, keys, settings.signupOpen);
    await onStep("written");

    const wrong = await verifyImport(target, keys, settings).catch((error) => {
      throw new ImportStop("comparison_failed", `The comparison did not finish (${error.code ?? error.name}).`);
    });
    if (wrong.length) throw new ImportStop("comparison_failed", "What was written differs from what the rules give.", wrong);
    const { rows } = await target.query(`UPDATE "Instance" SET "readyAt" = now() RETURNING "readyAt"`);
    if (rows.length !== 1 || !rows[0].readyAt) throw new ImportStop("comparison_failed", "The new database did not take the date that opens it.", ["Instance instance"]);
    return plan.report;
  } finally {
    await target.end().catch(() => {});
  }
}

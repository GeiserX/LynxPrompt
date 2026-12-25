// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkInstance, lockTarget } from "@/server/instance";
import { migrate } from "@/server/migrate";
import { MIGRATIONS, readSchema } from "@/server/schema";
import { base, connect, database, dropDatabases, logins, migrated, prisma, serverOf, withClient, withSchema } from "./databases";

vi.setConfig({ testTimeout: 60_000 });
const KEY = "c1".repeat(32);

describe.runIf(base)("the command that makes the tables", () => {
  const folder = mkdtempSync(join(tmpdir(), "instance-bundle-"));
  const bundle = join(folder, "instance.cjs");
  // The file of the image, as its build makes it
  beforeAll(() => void execFileSync("npm", ["run", "--silent", "build:instance", "--", `--outfile=${bundle}`, "--log-level=error"]));
  afterAll(async () => {
    rmSync(folder, { recursive: true });
    await dropDatabases();
  }, 60_000);

  const command = (args: string[], env: Record<string, string>) =>
    spawnSync("node", [bundle, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv });
  const history = (db: pg.Client) => db.query(`SELECT migration_name, checksum, applied_steps_count, finished_at IS NOT NULL AS finished, logs, rolled_back_at FROM "_prisma_migrations" ORDER BY 1`);
  /** Everything that PostgreSQL knows about the tables, in the words of Prisma. */
  const differs = (url: string) => prisma(["migrate", "diff", "--config=prisma/prisma.config.ts", "--from-config-datasource", "--to-schema", resolve("prisma/schema.prisma"), "--exit-code"], { DATABASE_URL: url });

  it("makes what the migration tool makes, and the tool sees nothing left to do", async () => {
    const [url, other] = [await database("mine"), await migrated("prisma")];
    expect(command(["migrate"], { ...logins(url) })).toMatchObject({ status: 0, stderr: "", stdout: `${JSON.stringify({ migrated: MIGRATIONS }, null, 2)}\n` });
    const [one, two] = [await withClient(url, history), await withClient(other, history)];
    expect(one.rows).toEqual(two.rows);
    const shape = async (at: string) => withClient(at, async (db) => {
      const { tables, columns, enums } = await readSchema(db);
      const { rows: checks } = await db.query("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace ORDER BY 1, 2");
      const { rows: indexes } = await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() ORDER BY 1");
      const { rows: history } = await db.query(`SELECT column_name, data_type, character_maximum_length, is_nullable FROM information_schema.columns WHERE table_name = '_prisma_migrations' ORDER BY 1`);
      return { tables: tables.sort(), columns: columns.map((c) => JSON.stringify(c)).sort(), enums, checks, indexes, history };
    });
    expect(await shape(url)).toEqual(await shape(other));
    expect((await differs(url)).status).toBe(0);
    const { status, output } = await prisma(["migrate", "deploy", "--config=prisma/prisma.config.ts"], { DATABASE_URL: url });
    expect({ status, output }).toMatchObject({ status: 0, output: expect.stringContaining("No pending migrations") });
  });

  it("changes nothing the second time, also with rows in the database", async () => {
    const url = await database("twice");
    const env = { ...logins(url), DATA_ENCRYPTION_KEY: KEY };
    expect(command(["fresh"], env)).toMatchObject({ status: 0, stderr: "" });
    const before = await withClient(url, async (db) => [(await history(db)).rows, (await db.query(`SELECT * FROM "Instance"`)).rows]);
    expect(command(["migrate"], env)).toMatchObject({ status: 0, stdout: `${JSON.stringify({ migrated: [] }, null, 2)}\n` });
    expect(await withClient(url, async (db) => [(await history(db)).rows, (await db.query(`SELECT * FROM "Instance"`)).rows])).toEqual(before);
    expect(command(["fresh"], env)).toMatchObject({ status: 1, stderr: expect.stringContaining("not_empty") });
  });

  it("makes the schema that the address names", async () => {
    const url = withSchema(await database("schema"), "Lynx 5");
    expect(command(["fresh"], { ...logins(url), DATA_ENCRYPTION_KEY: KEY })).toMatchObject({ status: 0, stderr: "" });
    const { rows } = await withClient(url.replace(/\?.*/, ""), (db) => db.query("SELECT schemaname FROM pg_tables WHERE tablename IN ('User', '_prisma_migrations')"));
    expect(rows).toEqual([{ schemaname: "Lynx 5" }, { schemaname: "Lynx 5" }]);
  });

  it.each([
    ["a database of 4.x", (label: string) => migrated(label, "users")],
    ["the blog of 4.x, whose first migration has the same name", (label: string) => migrated(label, "blog")],
    ["tables without their foreign keys, as a restore leaves them that stopped", async (label: string) => made(await kept(label), NO_KEYS)],
    ["tables of which one is gone", async (label: string) => made(await kept(label), `DROP TABLE "Version"`)],
    ["tables of another program", async (label: string) => made(label, `CREATE TABLE "Notes" (id int)`)],
    ["a type that somebody made", async (label: string) => made(label, `CREATE TYPE "UserRole" AS ENUM ('user')`)],
    ["a migration that did not finish", async (label: string) => made(await kept(label), `UPDATE "_prisma_migrations" SET finished_at = NULL`)],
    ["a failed migration and no table", async (label: string) => made(await kept(label), `UPDATE "_prisma_migrations" SET finished_at = NULL; DROP TABLE ${TABLES}; DROP TYPE ${TYPES}`)],
    ["tables of a newer version", async (label: string) => made(await kept(label), NEWER)],
  ])("refuses %s, and leaves it as it was", async (what, make) => {
    const url = await make(`refused_${what.replace(/\W/g, "").slice(0, 24).toLowerCase()}`);
    const all = (db: pg.Client) => db.query("SELECT c.relname, c.xmin::text FROM pg_class c WHERE c.relnamespace = current_schema()::regnamespace ORDER BY 1").then((r) => r.rows);
    const before = await withClient(url, all);
    for (const name of ["migrate", "fresh"]) {
      expect(command([name], { ...logins(url), DATA_ENCRYPTION_KEY: KEY }), name).toMatchObject({ status: 1, stderr: expect.stringMatching(/^unknown_schema: .*Nothing was changed\.\n$/) });
    }
    expect(await withClient(url, all)).toEqual(before);
    // Nor does the server start on it
    await expect(withClient(url, (db) => checkInstance(db, { current: Buffer.from(KEY, "hex") }))).rejects.toMatchObject({ code: expect.stringMatching(/^(unknown_schema|not_migrated)$/) });
  });

  it("the server does not start on tables of a newer version, and not on ones that are not whole, also when they were in use", async () => {
    const keys = { current: Buffer.from(KEY, "hex") };
    for (const [label, sql, why] of [["newer", NEWER, /newer version/], ["cut", NO_KEYS, /not whole.*Restore the backup into a new, empty database/]] as const) {
      const url = await database(label);
      expect(command(["fresh"], { ...logins(url), DATA_ENCRYPTION_KEY: KEY })).toMatchObject({ status: 0 });
      await withClient(url, async (db) => {
        await checkInstance(db, keys);
        await db.query(sql);
        await expect(checkInstance(db, keys)).rejects.toMatchObject({ code: "unknown_schema", message: expect.stringMatching(why) });
      });
    }
  });

  it("waits for nobody: a second one at the same time stops", async () => {
    const url = await database("busy");
    await withClient(url, async (db) => {
      expect(await lockTarget(db)).toBe(true);
      expect(command(["migrate"], { ...logins(url) })).toMatchObject({ status: 1, stderr: expect.stringContaining("busy") });
      await migrate(db, "public", serverOf(url).login);
    });
  });

  it("the server does not start on a database that lacks a migration, and says which command helps", async () => {
    const keys = { current: Buffer.from(KEY, "hex") };
    const url = await database("lacks");
    const db = await connect(url);
    try {
      await expect(checkInstance(db, keys)).rejects.toMatchObject({ code: "not_migrated", message: expect.stringMatching(/fresh.*import.*migrate/) });
      await migrate(db, "public", serverOf(url).login);
      await expect(checkInstance(db, keys)).rejects.toMatchObject({ code: "not_started" });
      await db.query(`UPDATE "_prisma_migrations" SET migration_name = 'another'`);
      await expect(checkInstance(db, keys)).rejects.toMatchObject({ code: "unknown_schema" });
    } finally {
      await db.end();
    }
  });

  it("asks for the settings of an import before it makes a table", async () => {
    const url = await database("asks");
    expect(command(["import"], { ...logins(url), DATA_ENCRYPTION_KEY: KEY })).toMatchObject({ status: 1, stderr: expect.stringContaining("IMPORT_") });
    expect((await withClient(url, readSchema)).tables).toEqual([]);
  });

  it("asks for TLS when the server would", async () => {
    // The PostgreSQL of the tests has none, so asking shows as a refusal
    const url = await database("tls");
    expect(command(["migrate"], { ...logins(url), DB_SSL: "true" })).toMatchObject({ status: 1 });
    // Not even when the address says something else
    const plain = Object.assign(new URL(url), { search: "sslmode=disable" }).toString();
    for (const name of ["migrate", "fresh", "rewrap"]) {
      const { status, stderr } = command([name], { ...logins(url), DATABASE_OWNER_URL: plain, DATA_ENCRYPTION_KEY: KEY, DB_SSL: "true" });
      expect([status, stderr], name).toEqual([1, "With DB_SSL=true, DATABASE_OWNER_URL may not have sslmode or another parameter that begins with ssl\n"]);
    }
    expect(command(["migrate"], { ...logins(url), DATABASE_OWNER_URL: plain })).toMatchObject({ status: 0 });
    expect(command(["migrate"], { ...logins(url) })).toMatchObject({ status: 0 });
  });
});

const TABLES = `"User", "Account", "Session", "VerificationToken", "CliSession", "ApiToken", "Collection", "Item", "Version", "Instance"`;
const NEWER = `INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at) VALUES ('x', 'x', '20990101000000_later', now())`;
const NO_KEYS = `DO $$ DECLARE f record; BEGIN FOR f IN SELECT conrelid::regclass AS t, conname FROM pg_constraint WHERE contype = 'f' LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', f.t, f.conname); END LOOP; END $$`;
const TYPES = `"UserRole", "TokenRole", "TokenScope", "CliSessionStatus", "Visibility", "ItemKind", "InstanceStart"`;
/** Runs SQL in a new database, or in the one of an address. */
async function made(labelOrUrl: string, sql: string): Promise<string> {
  const url = labelOrUrl.includes("://") ? labelOrUrl : await database(labelOrUrl);
  await withClient(url, (db) => db.query(sql));
  return url;
}
const kept = (label: string) => migrated(label);

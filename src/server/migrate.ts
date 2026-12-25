import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { escapeIdentifier, type ClientBase } from "pg";
import { InstanceError, lockTarget } from "./instance";
import { letServerIn, type Login } from "./login";
import { isMigrated, mayNot, MIGRATIONS, readSchema, selectSchema } from "./schema";

type Queryable = Pick<ClientBase, "query">;

/** The table of the migration tool, so that `prisma migrate` and this command can follow each other. */
const HISTORY = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL,
  "logs" TEXT,
  "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

const OTHER = "This database holds something else than version 5, or a migration that did not finish. Name a new, empty one.";
const refuse = (why: string) => new InstanceError("unknown_schema", `${why} Nothing was changed.`);

/** What a database of version 5 still lacks. Every other database that holds something is refused. */
async function pending(db: Queryable): Promise<string[]> {
  const { tables, enums, migrations } = await readSchema(db);
  if (!tables.length && !Object.keys(enums).length && !migrations?.length) return MIGRATIONS;
  if (!migrations?.length) throw refuse(OTHER);
  if (migrations.length > MIGRATIONS.length && MIGRATIONS.every((m) => migrations.includes(m))) throw refuse("A newer version of LynxPrompt made these tables. Run that version.");
  const [done, next] = [MIGRATIONS.slice(0, migrations.length), MIGRATIONS.slice(migrations.length)];
  if (!done.every((m) => migrations.includes(m))) throw refuse(OTHER);
  return next;
}

/**
 * Makes the tables, or brings them to this version, and says which migrations
 * ran. Then it gives the login of the server its rights, also when no migration ran:
 * a restored dump brings none. All of it is one transaction, so an error leaves the
 * database as it was.
 * The files are the ones of the folder that the command starts in.
 */
export async function migrate(db: Queryable, schema: string, server: Login): Promise<string[]> {
  if (!(await lockTarget(db))) throw new InstanceError("busy", "Another start, import, migration or rewrap is running on this database.");
  await db.query("BEGIN");
  try {
    if (!(await db.query("SELECT current_schema() AS name")).rows[0].name) {
      await db.query(`CREATE SCHEMA ${escapeIdentifier(schema)}`);
      await selectSchema(db, schema);
    }
    const names = await pending(db);
    await db.query(HISTORY);
    for (const name of names) {
      const sql = readFileSync(resolve("prisma/migrations", name, "migration.sql"));
      await db.query(sql.toString("utf8"));
      await db.query(
        `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count") VALUES ($1, $2, now(), $3, 1)`,
        [randomUUID(), createHash("sha256").update(sql).digest("hex"), name]
      );
    }
    // A row of a migration that failed can be all that a database holds
    if (!(await isMigrated(db))) throw refuse(OTHER);
    await letServerIn(db, server);
    await db.query("COMMIT");
    return names;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw mayNot(error) ? refuse("The login in DATABASE_OWNER_URL does not own this database and its tables.") : error;
  }
}

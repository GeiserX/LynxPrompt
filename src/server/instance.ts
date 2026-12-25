import type { ClientBase } from "pg";
import sealing from "../../spec/sealing.json";
import database from "../../spec/database.json";
import { open, seal, sealedPrefix, SEALED_COLUMNS, type Keys, type SealedColumn } from "./sealing";

type Queryable = Pick<ClientBase, "query">;

const CHECK = sealing.keyCheck;
const TABLES = Object.keys(database.tables);

/** Why this server may not serve, or why a command stopped. */
export class InstanceError extends Error {
  constructor(readonly code: "not_started" | "import_unfinished" | "wrong_key" | "not_empty" | "busy" | "old_key_left", message: string) {
    super(message);
    this.name = "InstanceError";
  }
}

export const sealKeyCheck = (keys: Keys) => seal(keys, "Instance.keyCheck", CHECK.rowId, CHECK.plainText);

/** The one row of `Instance`, after the stored test value has opened. */
async function openInstance(db: Queryable, keys: Keys): Promise<{ keyCheck: Buffer; readyAt: Date | null }> {
  const { rows } = await db.query(`SELECT "keyCheck", "readyAt" FROM "Instance"`);
  if (!rows[0]) throw new InstanceError("not_started", "This database was never started. Run the fresh start or the import once.");
  let text: string;
  try {
    text = open(keys, "Instance.keyCheck", CHECK.rowId, rows[0].keyCheck).toString("utf8");
  } catch {
    throw new InstanceError("wrong_key", "The data key is not the one this database was written with.");
  }
  if (text !== CHECK.plainText) throw new InstanceError("wrong_key", "The stored test value holds another text.");
  return rows[0];
}

/** Every start of the server runs this first, and serves nothing when it throws. */
export async function checkInstance(db: Queryable, keys: Keys): Promise<void> {
  const { readyAt } = await openInstance(db, keys);
  if (!readyAt) throw new InstanceError("import_unfinished", "The import did not finish. Throw this database away and import again.");
}

/** One fresh start or import at a time. The lock ends with the connection. */
export async function lockTarget(db: Queryable): Promise<boolean> {
  return (await db.query("SELECT pg_try_advisory_lock(hashtext('lynxprompt'), 5) AS locked")).rows[0].locked;
}

/** The first table of version 5 that has a row, or null. */
export async function tableWithRows(db: Queryable): Promise<string | null> {
  for (const table of TABLES) if ((await db.query(`SELECT 1 FROM "${table}" LIMIT 1`)).rowCount) return table;
  return null;
}

/** Makes an empty database ready for a new installation. */
export async function freshStart(db: Queryable, keys: Keys, signupOpen: boolean): Promise<void> {
  if (!(await lockTarget(db))) throw new InstanceError("busy", "Another start or import is running on this database.");
  if (await tableWithRows(db)) throw new InstanceError("not_empty", "This database has rows. A fresh start needs an empty one.");
  await db.query(
    `INSERT INTO "Instance" ("id", "keyCheck", "signupOpen", "startedAs", "readyAt") VALUES ($1, $2, $3, 'fresh', now())`,
    [CHECK.rowId, sealKeyCheck(keys), signupOpen]
  );
}

/** Seals every value again that another key sealed. The server can run meanwhile, when it has both keys. */
export async function rewrap(db: Queryable, keys: Keys): Promise<Record<SealedColumn, number>> {
  const { keyCheck } = await openInstance(db, keys);
  const prefix = sealedPrefix(keys.current);
  const columns = SEALED_COLUMNS.filter((c) => c !== "Instance.keyCheck");
  const done = {} as Record<SealedColumn, number>;
  const old = (column: string) => `"${column}" IS NOT NULL AND substring("${column}" FROM 1 FOR 9) <> $1`;

  for (const name of columns) {
    const [table, column] = name.split(".");
    done[name] = 0;
    const { rows } = await db.query(`SELECT "id" FROM "${table}" WHERE ${old(column)}`, [prefix]);
    for (const { id } of rows) {
      const { rows: [row] } = await db.query(`SELECT "${column}" AS value FROM "${table}" WHERE "id" = $1 AND ${old(column).replace("$1", "$2")}`, [id, prefix]);
      if (!row) continue;
      const value = seal(keys, name, id, open(keys, name, id, row.value));
      // Only when nobody wrote meanwhile: what the server writes has the new key already
      const { rowCount } = await db.query(`UPDATE "${table}" SET "${column}" = $1 WHERE "id" = $2 AND "${column}" = $3`, [value, id, row.value]);
      done[name] += rowCount ?? 0;
    }
  }

  for (const name of columns) {
    const [table, column] = name.split(".");
    const { rows: [{ left }] } = await db.query(`SELECT count(*)::int AS left FROM "${table}" WHERE ${old(column)}`, [prefix]);
    if (left) throw new InstanceError("old_key_left", `${left} values of ${name} still have another key. Stop every process that has only the old key, and run rewrap again.`);
  }
  if (!keyCheck.subarray(0, 9).equals(prefix)) await db.query(`UPDATE "Instance" SET "keyCheck" = $1`, [sealKeyCheck(keys)]);
  return done;
}

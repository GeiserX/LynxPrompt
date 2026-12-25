import type { ClientBase } from "pg";
import sealing from "../../spec/sealing.json";
import { mayNot, seeAllOrFail, stateOf, targetProblem } from "./schema";
import { open, seal, sealedPrefix, SEALED_COLUMNS, type Keys, type SealedColumn } from "./sealing";

type Queryable = Pick<ClientBase, "query">;

const CHECK = sealing.keyCheck;

/** Why this server may not serve, or why a command stopped. */
export class InstanceError extends Error {
  constructor(readonly code: "not_migrated" | "not_started" | "import_unfinished" | "wrong_key" | "unknown_schema" | "not_empty" | "busy" | "old_key_left" | "server_login", message: string) {
    super(message);
    this.name = "InstanceError";
  }
}

export const sealKeyCheck = (keys: Keys) => seal(keys, "Instance.keyCheck", CHECK.rowId, CHECK.plainText);

export const NEWER = "A newer version of LynxPrompt made these tables. Run that version, or a newer one.";

/** The one row of `Instance`, after the stored test value has opened. */
async function openInstance(db: Queryable, keys: Keys): Promise<{ keyCheck: Buffer; readyAt: Date | null }> {
  const state = await stateOf(db);
  if (state === "newer") throw new InstanceError("unknown_schema", NEWER);
  if (state === "other") throw new InstanceError("unknown_schema", "This database is not one of version 5, or it is not whole, as after a restore that stopped. Restore the backup into a new, empty database.");
  if (state === "lacks") throw new InstanceError("not_migrated", "This database lacks tables of this version. For a new installation run the command `fresh` or `import` once. After an update run `migrate`.");
  const { rows } = await db.query(`SELECT "keyCheck", "readyAt" FROM "Instance"`);
  if (!rows[0]) throw new InstanceError("not_started", "This database was never started. Run the command `fresh` or `import` once.");
  let text: string;
  try {
    text = open(keys, "Instance.keyCheck", CHECK.rowId, rows[0].keyCheck).toString("utf8");
  } catch {
    throw new InstanceError("wrong_key", "DATA_ENCRYPTION_KEY is not the key that this database was written with. Put that key back.");
  }
  if (text !== CHECK.plainText) throw new InstanceError("wrong_key", "The stored test value holds another text.");
  return rows[0];
}

/** Every start of the server runs this first, and serves nothing when it throws. */
export async function checkInstance(db: Queryable, keys: Keys): Promise<void> {
  await openReady(db, keys);
}

async function openReady(db: Queryable, keys: Keys): Promise<{ keyCheck: Buffer }> {
  const { keyCheck, readyAt } = await openInstance(db, keys);
  if (!readyAt) throw new InstanceError("import_unfinished", "The import did not finish. Throw this database away and import again.");
  return { keyCheck };
}

/** One fresh start, import, migration or rewrap at a time. The lock ends with the connection, and whoever holds it sees every row or fails. */
export async function lockTarget(db: Queryable): Promise<boolean> {
  await seeAllOrFail(db);
  return (await db.query("SELECT pg_try_advisory_lock(hashtext('lynxprompt'), 5) AS locked")).rows[0].locked;
}

const busy = () => new InstanceError("busy", "Another start, import, migration or rewrap is running on this database.");

/** Makes an empty database ready for a new installation. */
export async function freshStart(db: Queryable, keys: Keys, signupOpen: boolean): Promise<void> {
  if (!(await lockTarget(db))) throw busy();
  const problem = await targetProblem(db);
  if (problem === "unknown_schema") throw new InstanceError(problem, "This database does not have the schema of version 5, or this role may not read all of it. Name an empty one, and use its owner.");
  if (problem) throw new InstanceError(problem, "This database has rows. A fresh start needs an empty one.");
  await db.query(
    `INSERT INTO "Instance" ("id", "keyCheck", "signupOpen", "startedAs", "readyAt") VALUES ($1, $2, $3, 'fresh', now())`,
    [CHECK.rowId, sealKeyCheck(keys), signupOpen]
  );
}

/** Seals every value again that another key sealed. The server can run meanwhile, when it has both keys. */
export async function rewrap(db: Queryable, keys: Keys): Promise<Record<SealedColumn, number>> {
  // Two runs with different keys would leave values of three
  if (!(await lockTarget(db))) throw busy();
  try {
    return await sealAgain(db, keys);
  } catch (error) {
    if (mayNot(error)) throw new InstanceError("unknown_schema", "This role may not read and change every row. Use the owner of the database.");
    throw error;
  } finally {
    await db.query("SELECT pg_advisory_unlock(hashtext('lynxprompt'), 5)").catch(() => {});
  }
}

async function sealAgain(db: Queryable, keys: Keys): Promise<Record<SealedColumn, number>> {
  const { keyCheck } = await openReady(db, keys);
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
  if (!keyCheck.subarray(0, 9).equals(prefix)) {
    const { rowCount } = await db.query(`UPDATE "Instance" SET "keyCheck" = $1 WHERE "id" = $2 AND "keyCheck" = $3`, [sealKeyCheck(keys), CHECK.rowId, keyCheck]);
    if (rowCount !== 1) throw new InstanceError("busy", "The stored test value changed meanwhile. Run rewrap again.");
  }
  return done;
}

/** Changes nothing on an account that is one already. */
export const MAKE_ADMIN = `UPDATE "User" SET "role" = 'admin', "updatedAt" = GREATEST(now(), "updatedAt" + interval '1 millisecond') WHERE "role" <> 'admin'`;

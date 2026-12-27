import { escapeIdentifier, type ClientBase, type ClientConfig } from "pg";
import database from "../../spec/database.json";
import sealing from "../../spec/sealing.json";
import { isOn, SettingError, settingReader } from "./settings";

type Queryable = Pick<ClientBase, "query">;
export type Column = { table: string; column: string; type: string; udt: string };
export type Schema = {
  /** Also the ones without a column. The table of the migration tool is not one of them. */
  tables: string[];
  columns: Column[];
  enums: Record<string, string[]>;
  /** The finished migrations by name, or null when there are none to trust: no table, or one that failed. */
  migrations: string[] | null;
};

/** The migrations of version 5, by the names of their folders. Every new one goes here too. */
export const MIGRATIONS = ["0_init"];
/** How many foreign keys the tables have after all of them. A restore makes these last, so a database that lacks one is not whole. */
const FOREIGN_KEYS = 9;

/** The neutral types of database.json in PostgreSQL. A sealed column holds bytes, whatever it seals. */
const TYPES: Record<string, string> = { string: "text", integer: "integer", boolean: "boolean", timestamp: "timestamp with time zone", json: "jsonb", bytes: "bytea" };
const typeOf = (name: string, type: string) => (sealing.sealedColumns.includes(name) ? "bytea" : TYPES[type.replace("?", "")]);

const TOOL = "_prisma_migrations";
/** The same names in any order, each as often. */
export function sameNames(a: string[], b: string[]): boolean {
  const [one, two] = [[...a].sort(), [...b].sort()];
  return one.length === two.length && one.every((name, i) => name === two[i]);
}

/** From here on a query fails when a policy would hide rows from this role. It gives no right to see them. */
export const seeAllOrFail = (db: Queryable) => db.query("SET row_security = off");
/** The error of PostgreSQL for that, and for a missing right. */
export const mayNot = (error: unknown) => (error as { code?: string } | null)?.code === "42501";

/** A database address as Prisma takes it. The driver does not know its `schema`, so that comes apart. */
export function readAddress(address: string): { connectionString: string; schema: string } {
  const url = new URL(address);
  const schema = url.searchParams.get("schema") || "public";
  url.searchParams.delete("schema");
  return { connectionString: url.toString(), schema };
}
/** TLS to the one database, for the server and for its commands. The driver prefers what the address says, so with `DB_SSL=true` the address may say nothing about it. Who calls this checks that it is an address. */
export function tlsOf(env: Record<string, string | undefined>, name: "DATABASE_URL" | "DATABASE_OWNER_URL"): Pick<ClientConfig, "ssl"> {
  const { read, done } = settingReader();
  const [tls, rejectUnauthorized] = [read(() => isOn(env, "DB_SSL", false)), read(() => isOn(env, "DB_SSL_REJECT_UNAUTHORIZED", true))];
  const address = env[name] ?? "";
  read(() => {
    // ssl, sslmode, sslcert, sslkey, sslrootcert and sslnegotiation
    if (tls && URL.canParse(address) && [...new URL(address).searchParams.keys()].some((key) => key.startsWith("ssl"))) throw new SettingError(`With DB_SSL=true, ${name} may not have sslmode or another parameter that begins with ssl`);
  });
  done();
  return tls ? { ssl: { rejectUnauthorized } } : {};
}
/** Every name without a schema means this one, for as long as the connection lives. */
export async function selectSchema(db: Queryable, schema: string): Promise<void> {
  await db.query(`SET search_path TO ${escapeIdentifier(schema)}`);
}

/** The finished migrations by name, or null when there are none to trust. */
async function readMigrations(db: Queryable): Promise<string[] | null> {
  const { rows } = await db.query(`SELECT "migration_name" AS name, "finished_at" IS NOT NULL AS finished FROM "${TOOL}" WHERE "rolled_back_at" IS NULL`);
  return rows.every((r) => r.finished) ? rows.map((r) => r.name) : null;
}

/**
 * Whether this version can use the schema of this connection:
 * - `ready`: every migration of this version has run, and the tables are all there.
 * - `lacks`: empty, or made by an older version.
 * - `newer`: made by a newer version.
 * - `other`: of another program or of 4.x, or not whole, as after a restore that stopped.
 */
export async function stateOf(db: Queryable): Promise<"ready" | "lacks" | "newer" | "other"> {
  const { rows: [{ history, names, keys }] } = await db.query(
    `SELECT to_regclass('"${TOOL}"') IS NOT NULL AS history, COALESCE(json_agg(c.relname), '[]') AS names,
       COALESCE(sum((SELECT count(*) FROM pg_constraint f WHERE f.conrelid = c.oid AND f.contype = 'f')), 0)::int AS keys
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname = ANY($1)`,
    [Object.keys(database.tables)]
  );
  const migrations = history ? await readMigrations(db) : [];
  if (!migrations?.length) return migrations && !names.length ? "lacks" : "other";
  if (!names.includes("Instance")) return "other";
  const lacks = MIGRATIONS.filter((m) => !migrations.includes(m));
  if (lacks.length) return migrations.length + lacks.length === MIGRATIONS.length ? "lacks" : "other";
  if (migrations.length > MIGRATIONS.length) return "newer";
  return names.length === Object.keys(database.tables).length && keys === FOREIGN_KEYS ? "ready" : "other";
}

/** What the schema of this connection holds. */
export async function readSchema(db: Queryable): Promise<Schema> {
  const { rows: tables } = await db.query(
    `SELECT relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND relkind IN ('r', 'p', 'f')`
  );
  const { rows: columns } = await db.query(
    // Not from information_schema: that one leaves out what this role may not read, and then a missing right looks like a missing column
    `SELECT c.relname AS "table", a.attname AS "column", CASE WHEN t.typcategory = 'A' THEN 'ARRAY' ELSE format_type(a.atttypid, NULL) END AS type, t.typname AS udt
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_type t ON t.oid = a.atttypid
     WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p', 'f') AND a.attnum > 0 AND NOT a.attisdropped AND c.relname <> '${TOOL}'`
  );
  const { rows: labels } = await db.query(
    `SELECT t.typname AS name, e.enumlabel AS value FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = current_schema()`
  );
  const enums: Schema["enums"] = {};
  for (const { name, value } of labels) (enums[name] ??= []).push(value);

  const migrations = tables.some((t) => t.name === TOOL) ? await readMigrations(db) : null;
  return { tables: tables.map((t) => t.name as string).filter((t) => t !== TOOL), columns, enums, migrations };
}

/** Why this is no empty database of version 5, or null when it is one. A fresh start and an import both need one. */
export async function targetProblem(db: Queryable): Promise<"unknown_schema" | "not_empty" | null> {
  try {
    return await problemOf(db);
  } catch (error) {
    if (mayNot(error)) return "unknown_schema";
    throw error;
  }
}

async function problemOf(db: Queryable): ReturnType<typeof targetProblem> {
  const { tables, columns, enums, migrations } = await readSchema(db);
  const want = Object.entries(database.tables).flatMap(([table, t]) => Object.entries(t.columns).map(([column, { type }]) => ({ name: `${table}.${column}`, type })));
  // The values of an enum are the ones of all its columns together
  const values: Schema["enums"] = {};
  for (const { name, type } of want.filter((c) => c.type.includes(" | "))) {
    const udt = columns.find((c) => `${c.table}.${c.column}` === name)?.udt ?? name;
    values[udt] = [...new Set([...(values[udt] ?? []), ...type.split(" | ")])];
  }
  const right =
    sameNames(tables, Object.keys(database.tables)) &&
    sameNames(columns.map((c) => `${c.table}.${c.column}`), want.map((c) => c.name)) &&
    // An enum has no type here. Its values are compared below
    want.every(({ name, type }) => type.includes(" | ") || columns.some((c) => `${c.table}.${c.column}` === name && c.type === typeOf(name, type))) &&
    sameNames(Object.keys(enums), Object.keys(values)) && Object.entries(values).every(([udt, list]) => sameNames(enums[udt], list)) &&
    migrations !== null && sameNames(migrations, MIGRATIONS);
  if (!right) return "unknown_schema";
  for (const table of tables) if ((await db.query(`SELECT 1 FROM "${table}" LIMIT 1`)).rowCount) return "not_empty";
  return null;
}

import pg from "pg";
import tablesSpec from "../../../spec/migration/tables.json";
import rules from "../../../spec/migration/rules.json";
import database from "../../../spec/database.json";
import { tableWithRows } from "../instance";
import { ImportStop, TYPES } from "./rules";
import { STORES, type ImportSettings, type Store } from "./settings";

export type Row = Record<string, unknown> & { id: string };
export type OldTable = keyof typeof tablesSpec.tables;
type Field = { to: string | string[]; how?: string };
type TableRule = { schema: Store; end: "copied" | "exported" | "dropped"; fields: Record<string, Field> };
export const TABLES = tablesSpec.tables as unknown as Record<OldTable, TableRule>;
export const TABLE_NAMES = Object.keys(TABLES) as OldTable[];

/** Everything the import reads. Dates are ISO text, JSON is the text of PostgreSQL. */
export type Source = {
  rows: Partial<Record<OldTable, Row[]>>;
  /** Rows per table, also of the ones that are only counted. No entry for a store that is absent. */
  counts: Partial<Record<OldTable, number>>;
  json: Partial<Record<OldTable, string[]>>;
};

/** What a rule needs to know about a row that ends here. Never its secrets. */
const NEEDED_OF_DROPPED: Partial<Record<OldTable, string>> = {
  CliSession: `"id", "userId", "apiTokenId", "token" IS NOT NULL AS "waiting"`,
  Authenticator: `"id", "userId"`,
};

const targets = (field: Field) => [field.to].flat();
export const goesTo = (table: OldTable, place: string) => Object.keys(TABLES[table].fields).filter((f) => targets(TABLES[table].fields[f]).includes(place));

/** A connection that honours the `schema` of a Prisma address. */
export async function connect(address: string): Promise<pg.Client> {
  const url = new URL(address);
  const schema = url.searchParams.get("schema") ?? "public";
  url.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 10_000 });
  // A connection that breaks between two queries: the next query says so
  client.on("error", () => {});
  await client.connect();
  await client.query(`SET search_path TO ${pg.escapeIdentifier(schema)}`);
  return client;
}

type Column = { table: string; column: string; type: string; udt: string };
async function columnsOf(db: pg.Client): Promise<Column[]> {
  const { rows } = await db.query(
    `SELECT c.table_name AS "table", c.column_name AS "column", c.data_type AS type, c.udt_name AS udt
     FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE' AND c.table_name <> '_prisma_migrations'`
  );
  return rows;
}

const listed = (columns: { table: string; column: string }[]) => columns.map((c) => `${c.table}.${c.column}`).sort();
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The finished migrations by name, or null when there are none to trust: no table, or one that failed. */
async function migrationsOf(db: pg.Client): Promise<string[] | null> {
  const { rows: [{ found }] } = await db.query(`SELECT to_regclass('"_prisma_migrations"') IS NOT NULL AS found`);
  if (!found) return null;
  const { rows } = await db.query(`SELECT "migration_name" AS name, "finished_at" IS NOT NULL AS finished FROM "_prisma_migrations" WHERE "rolled_back_at" IS NULL`);
  return rows.every((r) => r.finished) ? rows.map((r) => r.name as string).sort() : null;
}

const ENUM_VALUES: Record<string, string[]> = {
  ...Object.fromEntries(Object.entries(tablesSpec.enums).flatMap(([name, e]) => (typeof e === "object" && "values" in e ? [[name, e.values]] : []))),
  TemplateType: Object.keys(TYPES),
  ApiTokenRole: Object.keys(rules.tokens.roles),
  UserRole: Object.keys(rules.roles),
};

/** Whether this is the store that the settings name, of the last 4.x release. */
async function checkStore(db: pg.Client, store: Store): Promise<Column[]> {
  const columns = await columnsOf(db);
  if (!columns.some((c) => c.table in TABLES)) throw new ImportStop("source_unreachable", `The address of ${store} holds no 4.x tables.`);
  const migrations = await migrationsOf(db);
  if (!migrations || !same(migrations, [...rules.source.migrations[store]].sort())) {
    throw new ImportStop("upgrade_first", `${store} is not on the last 4.x release. Upgrade to it first, and check the address.`);
  }
  const want = TABLE_NAMES.filter((t) => TABLES[t].schema === store)
    .flatMap((table) => Object.keys(TABLES[table].fields).filter((f) => !targets(TABLES[table].fields[f]).includes("relation")).map((column) => ({ table, column })));
  if (!same(listed(columns), listed(want))) throw new ImportStop("unknown_schema", `${store} has a table or a column without a rule, or misses one.`);
  const { rows: values } = await db.query(
    `SELECT t.typname AS name, e.enumlabel AS value FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = current_schema()`
  );
  if (values.some((v) => !ENUM_VALUES[v.name]?.includes(v.value))) throw new ImportStop("unknown_schema", `${store} has an enum value without a rule.`);
  return columns;
}

/** Values as the exports have them, whatever the driver would make of them. */
function selected({ column, type, udt }: Column): string {
  const name = pg.escapeIdentifier(column);
  if (udt === "json" || udt === "jsonb") return `${name}::text AS ${name}`;
  if (type === "timestamp without time zone") return `to_char(${name}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${name}`;
  if (type === "ARRAY") return `${name}::text[] AS ${name}`;
  return name;
}

async function readStore(db: pg.Client, store: Store, columns: Column[], into: Source): Promise<void> {
  for (const table of TABLE_NAMES.filter((t) => TABLES[t].schema === store)) {
    const { end, fields } = TABLES[table];
    const kept = columns.filter((c) => c.table === table && !targets(fields[c.column]).includes("dropped"));
    const list = end === "dropped" ? NEEDED_OF_DROPPED[table] : kept.map(selected).join();
    into.counts[table] = Number((await db.query(`SELECT count(*) AS n FROM "${table}"`)).rows[0].n);
    if (!list) continue;
    into.rows[table] = (await db.query(`SELECT ${list} FROM "${table}" ORDER BY "id" COLLATE "C"`)).rows;
    into.json[table] = kept.filter((c) => c.udt === "json" || c.udt === "jsonb").map((c) => c.column);
  }
}

/** The new database: the schema of version 5 from its migrations, and no row. */
async function checkTarget(db: pg.Client): Promise<void> {
  const want = Object.entries(database.tables).flatMap(([table, { columns }]) => Object.keys(columns).map((column) => ({ table, column })));
  if (!same(listed(await columnsOf(db)), listed(want)) || !(await migrationsOf(db))?.length) {
    throw new ImportStop("unknown_schema", "The new database does not have the schema of version 5. Run db:migrate on an empty one.");
  }
  if (await tableWithRows(db)) throw new ImportStop("target_not_empty", "The new database has rows.");
}

/** Reads all stores, each from one moment, after every check of the sources and of the target. The target holds the lock already. */
export async function readSource(sources: ImportSettings["sources"], target: pg.Client): Promise<Source> {
  const open: { store: Store; db: pg.Client; columns: Column[] }[] = [];
  try {
    for (const store of STORES) {
      const address = sources[store];
      if (address === "absent" && store !== "users") continue;
      if (!address || address === "absent") throw new ImportStop("source_unreachable", `Nobody said where ${store} is${store === "users" ? "" : ", or that it is absent"}.`);
      let db: pg.Client;
      try {
        db = await connect(address);
      } catch (error) {
        throw new ImportStop("source_unreachable", `${store} cannot be read (${(error as { code?: string }).code ?? "no connection"}).`);
      }
      open.push({ store, db, columns: [] });
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      open.at(-1)!.columns = await checkStore(db, store);
      // The lock belongs to one database, whatever address leads to it
      const { rows: [{ free }] } = await db.query("SELECT pg_try_advisory_lock_shared(hashtext('lynxprompt'), 5) AS free");
      if (!free) throw new ImportStop("target_not_empty", `The new database is the one of ${store}.`);
      await db.query("SELECT pg_advisory_unlock_shared(hashtext('lynxprompt'), 5)");
    }
    await checkTarget(target);
    const source: Source = { rows: {}, counts: {}, json: {} };
    for (const { store, db, columns } of open) await readStore(db, store, columns, source);
    return source;
  } finally {
    await Promise.all(open.map(({ db }) => db.end().catch(() => {})));
  }
}

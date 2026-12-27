import pg, { type ClientConfig } from "pg";
import tablesSpec from "../../../spec/migration/tables.json";
import rules from "../../../spec/migration/rules.json";
import { connectionProblem, turnedAway } from "../login";
import { readAddress, readSchema, sameNames, seeAllOrFail, selectSchema, targetProblem, type Column } from "../schema";
import { ImportStop, TYPES } from "./rules";
import { SettingsError, STORES, type ImportSettings, type Store } from "./settings";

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

/** A connection that honours the `schema` of a Prisma address, and never leaves out a row in silence. */
export async function connect(address: string, tls: Pick<ClientConfig, "ssl"> = {}): Promise<pg.Client> {
  const { connectionString, schema } = readAddress(address);
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, ...tls });
  // A connection that breaks between two queries: the next query says so
  client.on("error", () => {});
  await client.connect();
  try {
    await selectSchema(client, schema);
    await seeAllOrFail(client);
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }
}

/** The new database, for the commands. */
const OWNER_TURNED_AWAY =
  "The database does not take the login in DATABASE_OWNER_URL. With the compose file or the chart its password is DB_OWNER_PASSWORD, and a database keeps the one from its first start. " +
  "So the database of an earlier installation can still be there. What to do: https://github.com/GeiserX/LynxPrompt/blob/main/docs/troubleshooting.md";
export const connectOwner = (address: string, tls?: Pick<ClientConfig, "ssl">): Promise<pg.Client> =>
  connect(address, tls).catch((error) => {
    throw turnedAway(error) ? new SettingsError(OWNER_TURNED_AWAY) : connectionProblem(error, "DATABASE_OWNER_URL");
  });

const listed = (columns: { table: string; column: string }[]) => columns.map((c) => `${c.table}.${c.column}`);

const ENUM_VALUES: Record<string, string[]> = {
  ...Object.fromEntries(Object.entries(tablesSpec.enums).flatMap(([name, e]) => (typeof e === "object" && "values" in e ? [[name, e.values]] : []))),
  TemplateType: Object.keys(TYPES),
  ApiTokenRole: Object.keys(rules.tokens.roles),
  UserRole: Object.keys(rules.roles),
};

/** Whether this is the store that the settings name, of the last 4.x release. */
async function checkStore(db: pg.Client, store: Store): Promise<Column[]> {
  const { tables, columns, enums, migrations } = await readSchema(db);
  if (!tables.some((t) => t in TABLES)) throw new ImportStop("source_unreachable", `The address of ${store} holds no 4.x tables.`);
  if (!migrations || !sameNames(migrations, rules.source.migrations[store])) {
    throw new ImportStop("upgrade_first", `${store} is not on the last 4.x release. Upgrade to it first, and check the address.`);
  }
  const mine = TABLE_NAMES.filter((t) => TABLES[t].schema === store);
  const want = mine.flatMap((table) => Object.keys(TABLES[table].fields).filter((f) => !targets(TABLES[table].fields[f]).includes("relation")).map((column) => ({ table, column })));
  if (!sameNames(tables, mine) || !sameNames(listed(columns), listed(want))) throw new ImportStop("unknown_schema", `${store} has a table or a column without a rule, or misses one.`);
  if (Object.entries(enums).some(([name, values]) => values.some((v) => !ENUM_VALUES[name]?.includes(v)))) throw new ImportStop("unknown_schema", `${store} has an enum value without a rule.`);
  return columns;
}

/** Dates that PostgreSQL takes and ISO text cannot show. `to_char` makes null of the infinite ones. */
async function checkDates(db: pg.Client, store: Store, columns: Column[]): Promise<void> {
  const found: string[] = [];
  for (const table of TABLE_NAMES.filter((t) => TABLES[t].schema === store)) {
    const mine = columns.filter((c) => c.table === table);
    const id = mine.some((c) => c.column === "id") ? `"id"` : "''";
    for (const { column } of mine.filter((c) => c.type.startsWith("timestamp"))) {
      const name = pg.escapeIdentifier(column);
      const { rows } = await db.query(`SELECT ${id} AS id FROM "${table}" WHERE NOT isfinite(${name}) OR ${name} < '0001-01-01' OR ${name} >= '10000-01-01' ORDER BY 1`);
      found.push(...rows.map((r) => `${table}.${column} ${r.id}`.trim()));
    }
  }
  if (found.length) throw new ImportStop("date_out_of_range", `${store} has dates that are infinite, before the year 1 or after the year 9999.`, found);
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
  const problem = await targetProblem(db);
  if (problem === "unknown_schema") throw new ImportStop(problem, "The new database does not have the schema of version 5, or this role may not read all of it. Name an empty one, and use its owner.");
  if (problem) throw new ImportStop("target_not_empty", "The new database has rows.");
}

/** Whatever goes wrong with a store is a reason to stop. The error of the database can quote a row, so only its code is shown. */
async function reading<T>(store: Store, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ImportStop) throw error;
    throw new ImportStop("source_unreachable", `${store} cannot be read (${(error as { code?: string }).code ?? "no connection"}).`);
  }
}

/** Reads all stores, each from one moment, after every check of the sources and of the target. The target holds the lock already. */
export async function readSource(sources: ImportSettings["sources"], target: pg.Client): Promise<Source> {
  const open: { store: Store; db: pg.Client; columns: Column[] }[] = [];
  try {
    for (const store of STORES) {
      const address = sources[store];
      if (address === "absent" && store !== "users") continue;
      if (!address || address === "absent") throw new ImportStop("source_unreachable", `Nobody said where ${store} is${store === "users" ? "" : ", or that it is absent"}.`);
      await reading(store, async () => {
        const db = await connect(address);
        const mine = { store, db, columns: [] as Column[] };
        open.push(mine);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        mine.columns = await checkStore(db, store);
        // The lock belongs to one database, whatever address leads to it
        const { rows: [{ free }] } = await db.query("SELECT pg_try_advisory_lock_shared(hashtext('lynxprompt'), 5) AS free");
        if (!free) throw new ImportStop("target_not_empty", `The new database is the one of ${store}.`);
        await db.query("SELECT pg_advisory_unlock_shared(hashtext('lynxprompt'), 5)");
        await checkDates(db, store, mine.columns);
      });
    }
    await checkTarget(target);
    const source: Source = { rows: {}, counts: {}, json: {} };
    for (const { store, db, columns } of open) await reading(store, () => readStore(db, store, columns, source));
    return source;
  } finally {
    await Promise.all(open.map(({ db }) => db.end().catch(() => {})));
  }
}

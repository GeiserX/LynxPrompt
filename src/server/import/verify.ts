import { createHash, createHmac } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import contract from "../../../spec/database.json";
import rules from "../../../spec/migration/rules.json";
import tablesSpec from "../../../spec/migration/tables.json";
import typesSpec from "../../../spec/migration/types.json";
import sealing from "../../../spec/sealing.json";
import { frontmatter, isJunk, kindRule, LIMITS, mayInstall, openZip, pathKey, pathRule, type Kind, type Limit, type ZipEntry } from "../../../packages/core/src";
import { open, SEALED_COLUMNS, type Keys, type SealedColumn } from "../sealing";
import { publicPathBefore } from "./public-path";
import type { ImportSettings } from "./settings";
import { connect } from "./source";

// The comparison of spec/migration.md. A mistake of the import must not be
// able to confirm itself. So this file reads the frozen copy and the uploads
// again, with queries of its own, and works the rules out a second time. It
// takes nothing from plan.ts, rules.ts, files.ts or run.ts, and nothing of
// source.ts but the connection. What it does share has tests of its own: the
// file rules and the zip reader of packages/core, the opening of sealed values,
// and the frozen copy of the public paths of 4.x.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of tables that the contract describes
type Row = Record<string, any>;
type Old = Record<string, Row[]>;
type OldTable = { schema: keyof ImportSettings["sources"]; fields: Record<string, { to: string | string[] }> };
const TABLES = Object.entries(tablesSpec.tables as unknown as Record<string, OldTable>);
const TYPES = typesSpec.types as Record<string, { kind: Kind; public: string; file: string | null; ext?: string }>;
const goes = (table: OldTable, column: string, place: string) => [table.fields[column]?.to].flat().includes(place);

// ---- reading

/** PostgreSQL writes every value as text, and this reads the text. No driver and no `to_char` in between. */
const READ: Record<string, (text: string) => unknown> = {
  boolean: (t) => t === "true",
  integer: Number,
  "timestamp without time zone": isoDate,
  "timestamp with time zone": isoDate,
  json: (jsonText) => ({ jsonText }),
  jsonb: (jsonText) => ({ jsonText }),
  "text[]": (t) => JSON.parse(t),
};
function isoDate(text: string): string {
  const [, day, time, part = ""] = /^(\S+) ([\d:]+)(?:\.(\d+))?(?:\+00)?$/.exec(text)!;
  return `${day}T${time}.${part.padEnd(3, "0")}Z`;
}

/** Bytes that are no UTF-8 throw. The usual reading puts U+FFFD there, which can also stand in the text itself. */
const utf8 = (data: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);

async function readTable(db: pg.Client, table: string, wanted: (column: string) => boolean = () => true): Promise<Row[]> {
  const { rows: columns } = await db.query(
    `SELECT attname AS name, format_type(atttypid, NULL) AS type FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`,
    [pg.escapeIdentifier(table)]
  );
  const list = columns.filter((c) => wanted(c.name)).map(({ name, type }) => ({ name, type, sql: pg.escapeIdentifier(name) }));
  const text = ({ type, sql }: { type: string; sql: string }) => (type === "bytea" ? sql : type.endsWith("[]") ? `to_json(${sql})::text AS ${sql}` : `${sql}::text AS ${sql}`);
  const { rows } = await db.query(`SELECT ${list.map(text).join()} FROM "${table}"`);
  return rows.map((row) => Object.fromEntries(list.map(({ name, type }) => [name, row[name] === null ? null : (READ[type]?.(row[name]) ?? row[name])])));
}
const asText = (db: pg.Client) => db.query("SET DateStyle TO 'ISO'; SET TimeZone TO 'UTC'");

async function readCopy(sources: ImportSettings["sources"]): Promise<{ old: Old; counts: Record<string, number> }> {
  const old: Old = {};
  const counts: Record<string, number> = {};
  for (const [store, address] of Object.entries(sources).filter(([, a]) => a !== "absent")) {
    const db = await connect(address!);
    try {
      await asText(db);
      for (const [name, table] of TABLES.filter(([, t]) => t.schema === store)) {
        counts[name] = Number((await db.query(`SELECT count(*) AS n FROM "${name}"`)).rows[0].n);
        const kept = (c: string) => c in table.fields && !goes(table, c, "dropped");
        if (Object.keys(table.fields).some((c) => kept(c) && !goes(table, c, "relation"))) old[name] = await readTable(db, name, kept);
      }
      if (store === "users") {
        old.CliSession = (await db.query(`SELECT "id", "apiTokenId" FROM "CliSession" WHERE "token" IS NOT NULL`)).rows;
        old.Authenticator = (await db.query(`SELECT DISTINCT "userId" FROM "Authenticator"`)).rows;
      }
    } finally {
      await db.end();
    }
  }
  return { old, counts };
}

// ---- what the rules give

const LONGEST: [Limit, string][] = [["nameCharacters", "name"], ["descriptionCharacters", "description"], ["noteCharacters", "note"]];

/** Kind, folder and file name of an old blueprint, and whether everyone may still read it. */
function placeOf({ id, type, content, repositoryPath, visibility, isPublic, teamId }: Row) {
  const { kind, public: shown, file, ext } = TYPES[type];
  const usual = file ?? `${id}${ext}`;
  const path: string | null = repositoryPath === "" ? null : repositoryPath;
  const good = (p: string) => pathRule(p) === null && !isJunk(p);
  const passes = (as: Kind, name: string) => kindRule(as, [{ path: name, data: Buffer.from(content, "utf8"), executable: false }]) === null;
  const parts = (path ?? "").split("/");
  const last = parts.pop()!;
  const folder = parts.join("/");

  let fits = path === null || good(path);
  if (kind === "skill") fits &&= passes("skill", "SKILL.md");
  if (kind === "agent") fits &&= path === null ? typeof (frontmatter(content) as Row | null)?.name === "string" : last.endsWith(".md");
  if (kind === "mcp") fits &&= path !== null && mayInstall("project", "mcp", path) && passes("mcp", last);

  let place: { kind: Kind; file: string; folder: string | null };
  if (fits && kind === "skill") place = { kind, file: "SKILL.md", folder: null };
  else if (fits) place = path === null ? { kind, file: usual, folder: null } : { kind, file: last, folder };
  else if (path === null) place = { kind: "instructions", file: file ?? `${id}.txt`, folder: null };
  else {
    const codexAgent = kind === "agent" && good(path) && /^\.codex\/agents\/[^/]+\.toml$/.test(path);
    const installable = mayInstall("project", "instructions", last) || mayInstall("project", "instructions", path);
    place = good(last) && (codexAgent || !installable)
      ? { kind: "instructions", file: last, folder: good(path) ? folder : null }
      : { kind: "instructions", file: `${id}.txt`, folder: null };
  }

  const stays = visibility === "PUBLIC" && isPublic && teamId === null && shown === "may stay" && fits;
  const before = publicPathBefore(repositoryPath);
  const sameName = place.file === (before === null ? usual : before.split("/").at(-1));
  return { ...place, fits, open: stays && sameName, renamed: stays && !sameName };
}

type Wanted = { tables: Record<string, Row[]>; ids: Record<string, string[]> };

function whatTheRulesGive(old: Old, key: Buffer, { cutoverAt, signIn }: ImportSettings): Wanted {
  const made = (what: string, from: string) => createHmac("sha256", key).update(`lynxprompt import 1:${what}:${from}`).digest("hex").slice(0, 32);
  const found: Record<string, Set<string>> = Object.fromEntries([...Object.keys(rules.report).filter((k) => k !== "about"), "passkey_accounts"].map((k) => [k, new Set()]));
  const count = (what: string, when: boolean, id: string) => { if (when) found[what].add(id); };
  const group = (rows: Row[], column: string) => {
    const groups = new Map<string, Row[]>();
    for (const row of rows) groups.set(row[column], groups.get(row[column]) ?? []).get(row[column])!.push(row);
    return groups;
  };

  const versionsOf = group(old.UserTemplateVersion, "templateId");
  const hierarchies = new Map(old.Hierarchy.map((h) => [h.id, h]));
  const Item: Row[] = [];
  const Version: Row[] = [];
  const publishers = new Set<string>();
  const spots = new Map<string, string>();
  for (const t of old.UserTemplate) {
    const place = placeOf(t);
    const stored = versionsOf.get(t.id) ?? [];
    const newest = stored.reduce<Row | null>((a, b) => (a && a.version > b.version ? a : b), null);
    const kept = newest !== null && newest.content === t.content;
    const current: number = kept ? newest.version : Math.max(t.currentVersion, (newest?.version ?? 0) + 1);
    for (const v of stored) Version.push({ id: v.id, itemId: t.id, number: v.version, note: v.changelog, createdAt: v.createdAt, path: place.file, text: v.content });
    if (!kept) {
      const createdAt = stored.reduce((date, v) => (v.createdAt > date ? v.createdAt : date), t.updatedAt);
      Version.push({ id: made("version", `${t.id}:${current}`), itemId: t.id, number: current, note: null, createdAt, path: place.file, text: t.content });
    }
    const home = hierarchies.get(t.hierarchyId);
    if (place.open) publishers.add(t.userId);
    Item.push({
      id: t.id, kind: place.kind, name: t.name, description: t.description, currentVersion: current, repositoryPath: place.folder, createdAt: t.createdAt, updatedAt: t.updatedAt,
      collectionId: place.open ? made("public", t.userId) : home && home.userId === t.userId ? home.id : made("personal", t.userId),
    });
    count("kind_not_kept", !place.fits, t.id);
    count("public_path_changed", place.renamed, t.id);
    const target = place.kind === "skill" ? `.agents/skills/${(frontmatter(t.content) as Row).name}/SKILL.md` : place.folder === null ? null : [place.folder, place.file].filter(Boolean).join("/");
    if (target !== null) {
      count("place_not_allowed", place.kind !== "skill" && !mayInstall("project", place.kind, target), t.id);
      const spot = JSON.stringify([Item.at(-1)!.collectionId, pathKey(target)]);
      const first = spots.get(spot) ?? t.id;
      spots.set(spot, first);
      if (first !== t.id) [first, t.id].forEach((i) => count("place_shared", true, i));
    }
    count("version_added", !kept, t.id);
    count("pointer_differs", current !== t.currentVersion, t.id);
    const path = Buffer.from(t.repositoryPath ?? "");
    count("above_limit", path.length > LIMITS.pathBytes || path.toString("latin1").split("/").some((s) => s.length > LIMITS.pathSegmentBytes), t.id);
  }

  const Collection: Row[] = [];
  for (const u of old.User) {
    const own = { userId: u.id, description: null, repositoryRoot: null };
    Collection.push({ ...own, id: made("personal", u.id), name: "Personal", visibility: "private", isPersonal: true, createdAt: u.createdAt, updatedAt: u.updatedAt });
    if (publishers.has(u.id)) Collection.push({ ...own, id: made("public", u.id), name: "Public", visibility: "public", isPersonal: false, createdAt: cutoverAt, updatedAt: cutoverAt });
  }
  for (const h of old.Hierarchy) {
    Collection.push({ ...h, visibility: "private", isPersonal: false });
    count("root_as_name", h.name === h.repositoryRoot, h.id);
  }

  const address = (u: Row): string => (u.email ?? "").trim().toLowerCase();
  const holders = new Map<string, number>();
  for (const u of old.User) holders.set(address(u), (holders.get(address(u)) ?? 0) + 1);
  const linkedTo = group(old.Account, "userId");
  const User = old.User.map((u) => {
    const email = address(u) !== "" && holders.get(address(u)) === 1 ? address(u) : null;
    const linked = (linkedTo.get(u.id) ?? []).map((a) => a.provider);
    const before = linked.some((p) => signIn.source.providers.includes(p)) || (u.email !== null && Boolean(signIn.source.mail || signIn.source.sso));
    const after = linked.some((p) => signIn.target.providers.includes(p)) || (email !== null && signIn.target.mail);
    count("sign_in_lost", before && !after, u.id);
    count("unreachable_before", !before, u.id);
    count("address_shared", email === null && address(u) !== "", u.id);
    return {
      id: u.id, name: u.name, email, emailVerified: email && u.emailVerified, role: u.role === "SUPERADMIN" ? "admin" : "user", canPublish: publishers.has(u.id),
      termsAcceptedAt: u.termsAcceptedAt, termsVersion: u.termsVersion, privacyAcceptedAt: u.privacyAcceptedAt, privacyVersion: u.privacyVersion,
      lastLoginAt: u.lastLoginAt, createdAt: u.createdAt, updatedAt: u.updatedAt,
    };
  });
  for (const { userId } of old.Authenticator) count("passkey_accounts", true, userId);

  const tokens = new Set(old.ApiToken.map((t) => t.id));
  for (const { id, apiTokenId } of old.CliSession) {
    const known = tokens.has(apiTokenId);
    count(known ? "handoff_unresolved" : "handoff_token_missing", true, known ? apiTokenId : id);
  }
  const ApiToken = old.ApiToken.map(({ lastFourChars, ...t }) => ({
    ...t, lastFour: lastFourChars, scope: "all", collectionId: null, role: ["FULL", "BLUEPRINTS_FULL"].includes(t.role) ? "write" : "read",
    revokedAt: t.revokedAt ?? (t.role === "PROFILE_FULL" || found.handoff_unresolved.has(t.id) ? cutoverAt : null),
  }));

  const tables: Wanted["tables"] = { User, Account: old.Account, Collection, Item, Version, ApiToken };
  overTheLimits(tables, cutoverAt, (id) => count("above_limit", true, id));
  return { tables, ids: Object.fromEntries(Object.entries(found).map(([k, set]) => [k, [...set]])) };
}

function overTheLimits({ User, Collection, Item, Version, ApiToken }: Wanted["tables"], cutoverAt: string, over: (id: string) => void): void {
  for (const row of [User, Collection, Item, Version, ApiToken].flat()) {
    if (LONGEST.some(([limit, column]) => [...(row[column] ?? "")].length > LIMITS[limit])) over(row.id);
  }
  const owners = new Map(Collection.map((c) => [c.id, c.userId]));
  const ownerOf = new Map(Item.map((i) => [i.id, owners.get(i.collectionId)]));
  const sums = new Map<string, number>();
  const add = (limit: Limit, id: string, n: number) => {
    const sum = (sums.get(`${limit} ${id}`) ?? 0) + n;
    sums.set(`${limit} ${id}`, sum);
    if (sum > LIMITS[limit]) over(id);
  };
  for (const c of Collection) add("collectionsPerUser", c.userId, 1);
  for (const i of Item) add("itemsPerUser", ownerOf.get(i.id), 1);
  for (const t of ApiToken) if (t.revokedAt === null && t.expiresAt > cutoverAt) add("tokensPerUser", t.userId, 1);
  for (const v of Version) {
    const size = Buffer.byteLength(v.text);
    add("unpackedBytesPerVersion", v.id, size);
    for (const [limit, id] of [["storedBytesPerUser", ownerOf.get(v.itemId)], ["storedBytesPerInstance", "instance"]] as const) add(limit, id, Math.max(size, LIMITS.countedBytesPerVersion));
  }
}

// ---- the new database

/** A row of the new database, opened. The file of a version stands for itself only when name, mode and every byte are right. */
function opened(table: string, row: Row, want: Row | undefined, keys: Keys): Row {
  const out = { ...row };
  for (const name of SEALED_COLUMNS.filter((c) => c.startsWith(`${table}.`))) {
    const column = name.split(".")[1];
    if (row[column] === null) continue;
    const plain = open(keys, name as SealedColumn, row.id, row[column]);
    out[column] = column === "archive" ? want?.archive !== undefined && holds(plain, want.path, want.archive) : utf8(plain);
  }
  return out;
}
function holds(zip: Buffer, path: string, data: Buffer): boolean {
  const [file, ...more] = openZip(zip);
  return !more.length && file?.name === path && !file.executable && file.unpack(data.length)?.equals(data) === true;
}

async function compareDatabase(db: pg.Client, wanted: Wanted, counts: Record<string, number>, keys: Keys, signupOpen: boolean): Promise<string[]> {
  const wrong: string[] = [];
  const report = { rows: counts, ...Object.fromEntries(Object.entries(wanted.ids).map(([k, list]) => [k, list.length])) };
  const tables: Record<string, Row[]> = {
    ...wanted.tables,
    Instance: [{ id: sealing.keyCheck.rowId, keyCheck: sealing.keyCheck.plainText, signupOpen, startedAs: "import", readyAt: null, importReport: report }],
  };
  for (const table of Object.keys(contract.tables)) {
    const want = new Map((tables[table] ?? []).map((row) => [row.id, row]));
    for (const row of await readTable(db, table)) {
      const mine = want.get(row.id);
      want.delete(row.id);
      let right = false;
      try {
        if (table === "Version" && mine) {
          const { path, text, ...columns } = mine;
          const archive = Buffer.from(text, "utf8");
          const manifest = JSON.stringify({ format: 1, files: [{ path, size: archive.length, sha256: createHash("sha256").update(archive).digest("hex"), executable: false }] });
          right = isDeepStrictEqual(opened(table, row, { path, archive }, keys), { ...columns, size: archive.length, fileCount: 1, archive: true, manifest });
        } else {
          const got = opened(table, row, undefined, keys);
          if (got.importReport) got.importReport = JSON.parse(got.importReport.jsonText);
          right = isDeepStrictEqual(got, mine);
        }
      } catch {
        // It does not open, or it holds no zip
      }
      if (!right) wrong.push(`${table} ${row.id ?? "?"}`);
    }
    for (const id of want.keys()) wrong.push(`${table} ${id}`);
  }
  return wrong;
}

// ---- the exports

const sorted = (rows: Row[], key: (row: Row) => string) => [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

function compareExports({ exportFolder, uploads }: ImportSettings, old: Old, ids: Wanted["ids"]): string[] {
  const templates = new Map(old.UserTemplate.map((t) => [t.id, t.userId]));
  const projects = new Map(old.Project.map((p) => [p.id, p.userId]));
  const ownerOf = (table: string, row: Row): string =>
    table === "User" ? row.id : table === "UserTemplateVersion" ? templates.get(row.templateId) : table === "GeneratedFile" ? projects.get(row.projectId) : row.userId;

  /** The rows of every table that goes to this place, by the name of their file. */
  const rowsFor = (place: string, mine: (table: string, row: Row) => boolean) =>
    new Map(
      TABLES.filter(([name, table]) => old[name] && Object.keys(table.fields).some((c) => goes(table, c, place))).map(([name, table]) => [
        `${name}.jsonl`,
        old[name].filter((row) => mine(name, row)).map((row) => Object.fromEntries(Object.entries(row).filter(([c]) => goes(table, c, place)))),
      ])
    );
  const inventory = uploads.flatMap(({ root, folder }) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).map((path) => ({ root, path, from: join(folder, path) })).filter(({ from }) => statSync(from).isFile())
  );
  const index = inventory.map(({ root, path, from }) => ({ root, path, size: statSync(from).size }));

  const checks = new Map<string, () => boolean>();
  const zip = (name: string, tables: Map<string, Row[]>, files: Map<string, string> = new Map()) =>
    checks.set(name, () => {
      const entries = new Map<string, ZipEntry>(openZip(readFileSync(join(exportFolder, name)), Infinity).map((e) => [e.name!, e]));
      if (entries.size !== tables.size + files.size || [...entries.values()].some((e) => e.executable)) return false;
      const bytes = (path: string, max: number) => entries.get(path)?.unpack(max) ?? null;
      return (
        [...tables].every(([path, rows]) => {
          const lines = utf8(bytes(path, 2 ** 31)!).split("\n");
          const got = lines.slice(0, -1).map((line) => JSON.parse(line) as Row);
          const key = path === "uploads.jsonl" ? (row: Row) => `${row.root}/${row.path}` : (row: Row) => row.id;
          // A name that stands twice in a line is gone after parsing, so the line has to come back the same
          return lines.at(-1) === "" && got.every((row, i) => JSON.stringify(row) === lines[i]) && isDeepStrictEqual(sorted(got, key), sorted(rows, key));
        }) &&
        [...files].every(([path, from]) => {
          const data = readFileSync(from);
          return bytes(path, data.length)?.equals(data) === true;
        })
      );
    });
  for (const u of old.User) zip(`owners/${encodeURIComponent(u.id)}.zip`, rowsFor("owner export", (table, row) => ownerOf(table, row) === u.id));
  zip("operator.zip", rowsFor("operator export", () => true).set("uploads.jsonl", index), new Map(inventory.map((u) => [`uploads/${u.root}/${u.path}`, u.from])));
  checks.set("ids.json", () => {
    const got = JSON.parse(utf8(readFileSync(join(exportFolder, "ids.json")))) as Wanted["ids"];
    const inOrder = (all: Wanted["ids"]) => Object.fromEntries(Object.entries(all).map(([k, list]) => [k, [...list].sort()]));
    return isDeepStrictEqual(inOrder(got), inOrder(ids));
  });

  const passes = (check: () => boolean) => {
    try {
      return check();
    } catch {
      return false;
    }
  };
  const wrong = [...checks].filter(([, check]) => !passes(check)).map(([name]) => name);
  const list = (folder: string) => {
    try {
      return readdirSync(join(exportFolder, folder)).map((n) => join(folder, n));
    } catch {
      return [];
    }
  };
  return [...wrong, ...[...list("owners"), ...list("").filter((n) => n !== "owners")].filter((n) => !checks.has(n))];
}

/** Everything in the new database and in the export folder that is not what the rules give: `<Table> <id>`, or the name of a file. */
export async function verifyImport(target: pg.Client, keys: Keys, settings: ImportSettings): Promise<string[]> {
  const { old, counts } = await readCopy(settings.sources);
  const wanted = whatTheRulesGive(old, keys.current, settings);
  await asText(target);
  return [...compareExports(settings, old, wanted.ids), ...(await compareDatabase(target, wanted, counts, keys, settings.signupOpen))];
}

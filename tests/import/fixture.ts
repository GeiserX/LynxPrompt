import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import contract from "../../spec/database.json";
import example from "../../spec/migration/example.json";
import sealing from "../../spec/sealing.json";
import tables from "../../spec/migration/tables.json";
import type { ImportSettings } from "@/server/import/settings";
import { connect } from "@/server/import/source";
import { SEALED_COLUMNS, open, type Keys, type SealedColumn } from "@/server/sealing";
import { database, dropDatabases, migrated } from "../server/databases";

// Made-up 4.x installations in databases that the migrations of 4.x built.

export const KEYS: Keys = { current: Buffer.from(sealing.testKeys.one.hex, "hex") };
export const CUTOVER = example.cutoverAt;
export const STORES = ["users", "app", "blog", "support"] as const;
type Store = (typeof STORES)[number];
export type Rows = Record<string, Record<string, unknown>[]>;

/** The app store lives in a schema of its own, as the settings of 4.x allow. */
const SCHEMA: Partial<Record<Store, string>> = { app: "lynx_app" };

/** Empty databases to copy: one per store, and the new one. */
export async function prepare(): Promise<void> {
  await Promise.all([...STORES.map((s) => migrated(s, s, SCHEMA[s])), migrated("new")]);
}

/** A copy of a prepared database. */
export async function copy(of: Store | "new" | string, label: string): Promise<string> {
  const schema = SCHEMA[of.split("_")[0] as Store];
  return `${await database(label, of)}${schema ? `?schema=${schema}` : ""}`;
}

/** Runs once per store. What a row does not say gets a value of its own, so that no two columns can be mixed up unseen. */
export async function fill(db: pg.Client, rows: Rows, everything: boolean): Promise<void> {
  const { rows: columns } = await db.query(
    `SELECT table_name AS t, column_name AS c, udt_name AS type, data_type AS kind, is_nullable = 'YES' OR column_default IS NOT NULL AS free
     FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY 1, ordinal_position`
  );
  let n = 0;
  for (const [table, list] of Object.entries(rows)) {
    for (const row of list) {
      const all: Record<string, unknown> = { ...row };
      for (const { c, type, kind, free } of columns.filter((x) => x.t === table)) {
        n++;
        if (c in row || (free && !everything)) continue;
        const values: Record<string, unknown> = {
          int4: n, int8: "9007199254740993", bool: n % 2 === 0, bytea: Buffer.from([n % 256]),
          timestamp: new Date(Date.UTC(2026, 0, 5, 10, 0, n % 60, n % 1000)).toISOString().slice(0, -1),
          jsonb: `{"${table}.${c}": 9007199254740993, "n": ${n}}`,
        };
        if (kind === "USER-DEFINED") continue;
        all[c] = kind === "ARRAY" ? [`${table}.${c} b ${n}`, `${table}.${c} "a", ${n}`] : (values[type] ?? `${table}.${c} ${n}`);
      }
      const names = Object.keys(all);
      await db.query(
        `INSERT INTO "${table}" (${names.map((c) => `"${c}"`).join()}) VALUES (${names.map((_, i) => `$${i + 1}`).join()})`,
        // A date of the fixture is UTC, like every date of 4.x
        Object.values(all).map((v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(v) ? v.slice(0, -1) : v))
      );
    }
  }
}

export async function using<T>(url: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = await connect(url);
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

/** The rows of a store as this test reads them: without the code of the importer. */
export async function rawRows(url: string): Promise<{ rows: Rows; json: Record<string, string[]> }> {
  return using(url, async (db) => {
    const { rows: columns } = await db.query(`SELECT table_name AS t, column_name AS c, udt_name AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name <> '_prisma_migrations'`);
    const out: Rows = {};
    const json: Record<string, string[]> = {};
    for (const t of new Set<string>(columns.map((x) => x.t))) {
      const mine = columns.filter((x) => x.t === t);
      const cast = (x: { c: string; type: string }) => (x.type === "timestamp" ? `extract(epoch from "${x.c}")::text` : x.type === "jsonb" ? `"${x.c}"::text` : `"${x.c}"`);
      const { rows } = await db.query(`SELECT ${mine.map((x) => `${cast(x)} AS "${x.c}"`).join()} FROM "${t}"`);
      json[t] = mine.filter((x) => x.type === "jsonb").map((x) => x.c);
      out[t] = rows.map((r) => Object.fromEntries(mine.map((x) => [x.c, x.type === "timestamp" && r[x.c] !== null ? new Date(Math.round(Number(r[x.c]) * 1000)).toISOString() : r[x.c]])));
    }
    return { rows: out, json };
  });
}

/** Every row of the new database, opened, with dates as text. The archive stays packed. */
export async function newRows(url: string, keys: Keys = KEYS): Promise<Rows> {
  return using(url, async (db) => {
    const out: Rows = {};
    const { rows: names } = await db.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`);
    for (const { t } of names) {
      const { rows } = await db.query(`SELECT * FROM "${t}" ORDER BY 1`);
      out[t] = rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([c, v]) => {
            if (v instanceof Date) return [c, v.toISOString()];
            if (v === null || !SEALED_COLUMNS.includes(`${t}.${c}` as SealedColumn)) return [c, v];
            const plain = open(keys, `${t}.${c}` as SealedColumn, row.id, v as Buffer);
            return [c, c === "archive" ? plain : plain.toString("utf8")];
          })
        )
      );
    }
    return out;
  });
}

/** The small installation of example.json. Columns that it leaves out are null or the default. */
export async function fillExample(db: pg.Client): Promise<void> {
  const { Team, User, ...rest } = example.source as unknown as Rows;
  const order = ["Hierarchy", "UserTemplate", "UserTemplateVersion", "ApiToken", "CliSession"];
  await fill(db, { Team, User, ...Object.fromEntries(order.map((t) => [t, rest[t]])) }, false);
}

const id = (kind: string, n: number) => `${kind}${String(n).padStart(25 - kind.length, "0")}`;
export const [u1, u2, u3, u4, u5] = [1, 2, 3, 4, 5].map((n) => id("usr", n));
export const tpl = (n: number) => id("tpl", n);
export const ver = (n: number) => id("ver", n);
export const hie = (n: number) => id("hie", n);
export const tok = (n: number) => id("tok", n);
export const SKILL = "---\nname: tidy-notes\ndescription: Räumt Notizen auf.\n---\nSteps with [[NAME|default]].\r\n";
export const LARGE = "ä".repeat(2_500_001);
const same = "2026-01-01T10:00:00.000Z";

/** An installation with a row in every table and a case for every rule. */
export const FULL: Rows = {
  Team: [{ id: "team1" }],
  User: [
    { id: u1, email: " One@example.com", role: "USER" },
    { id: u2, email: "two@example.com", role: "SUPERADMIN" },
    { id: u3, email: "same@example.com", role: "ADMIN" },
    { id: u4, email: "Same@example.com", role: "USER", name: "n".repeat(201) },
    { id: u5, email: null, role: "USER", name: null, lastLoginAt: null, termsAcceptedAt: null, termsVersion: null },
  ],
  Account: [
    { id: "acc1", userId: u2, provider: "github", access_token: "secret access", refresh_token: "secret refresh", id_token: "secret id" },
    { id: "acc2", userId: u3, provider: "google", providerEmail: null },
  ],
  Session: [{ userId: u1, sessionToken: "secret session" }],
  VerificationToken: [{ token: "secret link" }],
  Authenticator: [{ userId: u2 }, { userId: u2 }, { userId: u1 }],
  ApiToken: [
    { id: tok(1), userId: u1, role: "BLUEPRINTS_READONLY", expiresAt: "2027-01-01T00:00:00.000Z", revokedAt: null, lastUsedAt: null },
    { id: tok(2), userId: u1, role: "BLUEPRINTS_FULL", expiresAt: "2027-01-01T00:00:00.000Z", revokedAt: "2026-01-20T00:00:00.123Z" },
    { id: tok(3), userId: u2, role: "FULL", expiresAt: "2026-01-02T00:00:00.000Z", revokedAt: null },
    { id: tok(4), userId: u2, role: "PROFILE_FULL", expiresAt: "2027-01-01T00:00:00.000Z", revokedAt: null },
    { id: tok(5), userId: u2, role: "FULL", expiresAt: "2027-01-01T00:00:00.000Z", revokedAt: null },
  ],
  CliSession: [
    { id: "cli1", status: "COMPLETED", userId: u2, apiTokenId: tok(5), token: "secret waiting" },
    { id: "cli2", status: "PENDING", userId: null, apiTokenId: null, token: null },
    { id: "cli3", status: "COMPLETED", userId: u1, apiTokenId: null, token: "secret, and its token is gone" },
  ],
  TeamMember: [{ teamId: "team1", userId: u1, role: "ADMIN" }],
  TeamInvitation: [{ teamId: "team1", status: "PENDING", role: "MEMBER", token: "secret invitation" }],
  TeamSSOConfig: [{ teamId: "team1", provider: "OIDC", config: '{"clientSecret": "secret sso"}', domainVerificationToken: "secret domain" }],
  WizardDraft: [{ userId: u1, config: '{"count": 9007199254740993}' }, { userId: u2, config: "null" }],
  Preference: [{ userId: u1 }],
  Hierarchy: [
    { id: hie(1), userId: u1, name: "Example repo", repositoryRoot: "example/repo" },
    { id: hie(2), userId: u2, name: "example/other", repositoryRoot: "example/other", description: null },
    { id: hie(3), userId: u1, name: "ü".repeat(201), description: "d".repeat(1025) },
  ],
  UserTemplate: [
    // Two owners with the same text, number and date: only the keys and the variables tell the rows apart
    { id: tpl(1), userId: u1, type: "AGENTS_MD", content: "Same\n", currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(1), repositoryPath: "packages/api/AGENTS.md", variables: '{"NAME": "one"}', parentId: null },
    { id: tpl(2), userId: u2, type: "AGENTS_MD", content: "Same\n", currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(2), repositoryPath: "packages/api/AGENTS.md", variables: "null", parentId: tpl(1) },
    { id: tpl(3), userId: u2, type: "AGENT_SKILL", content: SKILL, currentVersion: 2, visibility: "PUBLIC", isPublic: true, teamId: null, hierarchyId: hie(2), repositoryPath: ".claude/skills/tidy-notes/SKILL.md", variables: null, parentId: null },
    { id: tpl(4), userId: u2, type: "AGENT_DEFINITION", content: "---\nname: reviewer\n---\nReview.\n", currentVersion: 1, visibility: "PUBLIC", isPublic: true, teamId: null, hierarchyId: null, repositoryPath: "work/.claude/agents/reviewer.md", parentId: null },
    { id: tpl(5), userId: u2, type: "AGENT_DEFINITION", content: 'name = "reviewer"\n', currentVersion: 1, visibility: "PUBLIC", isPublic: true, teamId: null, hierarchyId: null, repositoryPath: ".codex/agents/reviewer.toml", parentId: null },
    { id: tpl(6), userId: u1, type: "MCP_CONFIG", content: '{"mcpServers":{"docs":{"url":"https://docs.example"}}}', currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: null, repositoryPath: ".cursor/mcp.json", parentId: null },
    { id: tpl(7), userId: u1, type: "CLAUDE_MD", content: "Use tabs.", currentVersion: 9, visibility: "TEAM", isPublic: false, teamId: "team1", hierarchyId: null, repositoryPath: "dir\\CLAUDE.md", parentId: null },
    { id: tpl(8), userId: u1, type: "CURSOR_RULES", content: "", currentVersion: 5, visibility: "PUBLIC", isPublic: true, teamId: null, hierarchyId: hie(1), repositoryPath: null, parentId: null },
    { id: tpl(9), userId: u1, type: "AGENTS_MD", content: "New text\n", currentVersion: 2, visibility: "PUBLIC", isPublic: true, teamId: null, hierarchyId: hie(1), repositoryPath: "work/Plan-Birch.md", updatedAt: "2026-01-01T09:00:00.007Z", parentId: null },
    { id: tpl(10), userId: u3, type: "CUSTOM", content: LARGE, currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(1), repositoryPath: "", parentId: null },
    // A place that no client may write, two skills with one name, and the place of the first item in other capitals
    { id: tpl(11), userId: u1, type: "CLAUDE_COMMAND", content: "Deploy.", currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(1), repositoryPath: "work/.claude/commands/deploy.md", parentId: null },
    { id: tpl(12), userId: u1, type: "AGENT_SKILL", content: SKILL, currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(1), repositoryPath: ".claude/skills/tidy-notes/SKILL.md", parentId: null },
    { id: tpl(13), userId: u1, type: "AGENT_SKILL", content: SKILL, currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(1), repositoryPath: "work/.agents/skills/tidy-notes/SKILL.md", parentId: null },
    { id: tpl(14), userId: u1, type: "AGENTS_MD", content: "Same\n", currentVersion: 1, visibility: "PRIVATE", isPublic: false, teamId: null, hierarchyId: hie(1), repositoryPath: "Packages/API/AGENTS.md", parentId: null },
  ],
  UserTemplateVersion: [
    { id: ver(1), templateId: tpl(1), version: 1, content: "Same\n", variables: '{"NAME": "one"}', changelog: "Note of one", createdAt: same },
    { id: ver(2), templateId: tpl(2), version: 1, content: "Same\n", variables: "null", changelog: "Note of two", createdAt: same },
    { id: ver(3), templateId: tpl(3), version: 1, content: "Not a skill yet", variables: null, changelog: null, createdAt: same },
    { id: ver(4), templateId: tpl(3), version: 2, content: SKILL, variables: '{"NAME": "two"}', changelog: "", createdAt: same },
    { id: ver(5), templateId: tpl(4), version: 1, content: "---\nname: reviewer\n---\nReview.\n", changelog: "🙂".repeat(501), createdAt: same },
    { id: ver(6), templateId: tpl(7), version: 2, content: "Use tabs.", createdBy: "gone", createdAt: same },
    { id: ver(7), templateId: tpl(9), version: 1, content: "Old text\n", createdAt: "2026-01-03T10:00:00.008Z" },
    { id: ver(8), templateId: tpl(9), version: 3, content: "Later text\n", createdAt: "2026-01-02T10:00:00.000Z" },
    { id: ver(9), templateId: tpl(11), version: 1, content: "Deploy.", createdAt: same },
    { id: ver(10), templateId: tpl(12), version: 1, content: SKILL, createdAt: same },
    { id: ver(11), templateId: tpl(13), version: 1, content: SKILL, createdAt: same },
    { id: ver(12), templateId: tpl(14), version: 1, content: "Same\n", createdAt: same },
  ],
  Project: [{ id: "prj1", userId: u1 }],
  GeneratedFile: [{ projectId: "prj1", type: "CLAUDE_MD" }],
  TemplateFavorite: [{ userId: u1, templateId: "gone" }],
  TemplateDownload: [{ userId: u1 }, { userId: null }],
};

export const FULL_APP: Rows = {
  SystemTemplate: [{ type: "AGENTS_MD", tier: "LONG" }], WizardStep: [{ conditions: null }], DecisionRule: [{}], AIPlatform: [{}],
  Language: [{ id: "lang1" }], Framework: [{ languageId: "lang1" }], FederatedInstance: [{}],
};
export const FULL_BLOG: Rows = { BlogPost: [{ status: "PUBLISHED" }, { status: "DRAFT", publishedAt: null }] };
export const FULL_SUPPORT: Rows = {
  SupportCategory: [{ id: "cat1" }], SupportTag: [{ id: "tag1" }], SupportPost: [{ id: "post1", categoryId: "cat1", status: "OPEN" }],
  SupportPostTag: [{ postId: "post1", tagId: "tag1" }], SupportVote: [{ postId: "post1" }],
  SupportComment: [{ id: "com1", postId: "post1", parentId: null }, { id: "com2", postId: "post1", parentId: "com1" }],
};

export const UPLOADS: Record<string, Buffer> = {
  [`avatars/${u1}/face.png`]: Buffer.from([0x89, 0x50, 0, 255, 13, 10]),
  "blog/used.webp": Buffer.alloc(3000, "x"),
  "blog/not used ü.webp": Buffer.alloc(0),
};
const folders: string[] = [];
export function newFolder(): string {
  folders.push(mkdtempSync(join(tmpdir(), "lp5-")));
  return folders.at(-1)!;
}
export async function cleanUp(): Promise<void> {
  folders.forEach((f) => rmSync(f, { recursive: true, force: true }));
  await dropDatabases();
}

export function uploadFolder(): string {
  const folder = newFolder();
  for (const [path, data] of Object.entries(UPLOADS)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), data);
  }
  return folder;
}

export function settings(sources: ImportSettings["sources"], target: string, more: Partial<ImportSettings> = {}): ImportSettings {
  return {
    sources, target, uploads: [], cutoverAt: CUTOVER, signupOpen: false, acceptedLost: null,
    signIn: { source: { mail: true, providers: ["github"], sso: false }, target: { mail: true, providers: ["github"] } },
    exportFolder: join(newFolder(), "export"),
    ...more,
  };
}

export const tableRules = tables.tables as unknown as Record<string, { schema: string; end: string; fields: Record<string, { to: string | string[]; how?: string }> }>;

export const [usr1, usr2] = [example.source.User[0].id, example.source.User[1].id];
let copies = 0;
export type Sources = Record<Store, string>;

/** The installation of example.json in databases of its own. */
export async function small(): Promise<Sources> {
  await prepare();
  const sources = Object.fromEntries(await Promise.all(STORES.map(async (s) => [s, await copy(s, `${s}_small`)] as const))) as Sources;
  await using(sources.users, fillExample);
  return sources;
}
export const target = () => copy("new", `new_${copies++}`);

/** An installation with a row in every table, and the settings that import it. */
export async function full(): Promise<ImportSettings> {
  await prepare();
  const sources = {} as Sources;
  for (const [store, rows] of [["users", FULL], ["app", FULL_APP], ["blog", FULL_BLOG], ["support", FULL_SUPPORT]] as const) {
    sources[store] = await copy(store, `${store}_full`);
    await using(sources[store], (db) => fill(db, rows, true));
  }
  const signIn = { source: { mail: true, providers: ["github", "google"], sso: false }, target: { mail: true, providers: ["github", "google"] } };
  return settings(sources, await target(), { signIn, acceptedLost: 1, uploads: [{ root: "images", folder: uploadFolder() }], signupOpen: true });
}
/** The same import once more, into a new database and a new folder. */
export const again = async (run: ImportSettings): Promise<ImportSettings> => ({ ...run, target: await target(), exportFolder: join(newFolder(), "export") });

/** The same installation after somebody changed the users store. */
export async function changed(sources: Sources, sql: string): Promise<Sources> {
  const users = await copy("users_small", `users_${copies++}`);
  await using(users, (db) => db.query(sql));
  return { ...sources, users };
}

export const rowsIn = (url: string) =>
  using(url, async (db) => {
    let n = 0;
    for (const table of Object.keys(contract.tables)) n += (await db.query(`SELECT 1 FROM "${table}"`)).rowCount ?? 0;
    return n;
  });

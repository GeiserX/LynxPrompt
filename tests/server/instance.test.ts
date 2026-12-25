// @vitest-environment node
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import contract from "../../spec/database.json";
import sealing from "../../spec/sealing.json";
import { checkInstance, freshStart, lockTarget, rewrap, sealKeyCheck } from "@/server/instance";
import { MIGRATIONS } from "@/server/schema";
import { open, seal, SEALED_COLUMNS, type Keys, type SealedColumn } from "@/server/sealing";
import { base, connect, dropDatabases, migrated, prisma, withClient } from "./databases";

const one: Keys = { current: randomBytes(32) };
const two: Keys = { current: randomBytes(32) };
const both: Keys = { current: two.current, previous: one.current };

it.runIf(process.env.GITHUB_ACTIONS === "true")("CI gives these tests a database", () => {
  expect(base, "set MIGRATE_TEST_DATABASE_URL in the CI test job").toBeTruthy();
});

describe.runIf(base)("the database of version 5", () => {
  let url: string;
  let db: pg.Client;

  beforeAll(async () => {
    url = await migrated("instance");
    db = await connect(url);
  }, 60_000);
  afterAll(async () => {
    await db?.end();
    await dropDatabases();
  }, 60_000);
  beforeEach(async () => {
    await db.query(`TRUNCATE ${Object.keys(contract.tables).map((t) => `"${t}"`).join()} CASCADE`);
  });

  const insert = (table: string, row: Record<string, unknown>) =>
    db.query(
      `INSERT INTO "${table}" (${Object.keys(row).map((c) => `"${c}"`).join()}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join()})`,
      Object.values(row)
    );
  const now = new Date("2026-01-01T10:00:00.000Z");
  const user = (id: string, more = {}) => insert("User", { id, updatedAt: now, ...more });
  const collection = (id: string, userId: string, more = {}) => insert("Collection", { id, userId, name: id, updatedAt: now, ...more });
  const item = (id: string, collectionId: string, more = {}) => insert("Item", { id, collectionId, kind: "instructions", name: id, currentVersion: 1, updatedAt: now, ...more });
  const bytes = Buffer.from("sealed");
  const version = (id: string, itemId: string, more = {}) => insert("Version", { id, itemId, number: 1, size: 1, fileCount: 1, archive: bytes, manifest: bytes, ...more });
  const token = (id: string, userId: string, more = {}) =>
    insert("ApiToken", { id, userId, name: id, tokenHash: id, lastFour: "abcd", role: "read", scope: "all", expiresAt: now, ...more });
  const login = (id: string, more = {}) =>
    insert("CliSession", { id, codeHash: "h", codeChallenge: "c", machine: "m", address: "a", requestedRole: "read", requestedScope: "all", requestedDays: 30, expiresAt: now, ...more });
  const refused = async (work: Promise<unknown>, constraint: string) => {
    const error = await work.then(() => null, (e) => e);
    expect(error?.constraint, String(error)).toBe(constraint);
  };

  describe("its schema", () => {
    it("has the tables, columns, types and keys of database.json", async () => {
      const types: Record<string, string> = { string: "text", timestamp: "timestamptz", boolean: "bool", integer: "int4", bytes: "bytea", json: "jsonb" };
      const enums = (await db.query(`SELECT t.typname AS name, string_agg(e.enumlabel, ' | ' ORDER BY e.enumsortorder) AS values FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY 1`)).rows;
      const { rows } = await db.query(`SELECT table_name AS t, column_name AS c, udt_name AS type, is_nullable = 'YES' AS free, datetime_precision AS ms FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'`);
      const got = Object.fromEntries(rows.map((r) => [`${r.t}.${r.c}`, `${enums.find((e) => e.name === r.type)?.values ?? r.type}${r.free ? "?" : ""}${r.ms === null ? "" : ` ${r.ms}`}`]));
      // requestedRole is `read | write`: the enum has a third value, and a check refuses it
      got["CliSession.requestedRole"] = got["CliSession.requestedRole"].replace(" | read_link", "");
      const want = Object.fromEntries(
        Object.entries(contract.tables).flatMap(([t, { columns }]) =>
          Object.entries(columns as Record<string, { type: string; sealed?: boolean }>).map(([c, { type, sealed }]) => {
            const plain = type.replace("?", "");
            return [`${t}.${c}`, `${sealed ? "bytea" : (types[plain] ?? plain)}${type.endsWith("?") ? "?" : ""}${plain === "timestamp" ? " 3" : ""}`];
          })
        )
      );
      expect(got).toEqual(want);

      const { rows: keys } = await db.query(`SELECT tablename || ':' || substring(indexdef FROM '\\((.*)\\)') AS key FROM pg_indexes WHERE schemaname = 'public' AND indexdef LIKE 'CREATE UNIQUE%' AND indexdef NOT LIKE '%_pkey%' AND indexdef NOT LIKE '%WHERE%'`);
      expect(keys.map((k) => k.key.replaceAll('"', "").replace(", ", ",")).sort()).toEqual(
        ["Account:provider,providerAccountId", "ApiToken:tokenHash", "Session:tokenHash", "User:email", "Version:itemId,number"].sort()
      );
    });

    it("is what schema.prisma says", async () => {
      const { status, output } = await prisma(
        ["migrate", "diff", "--config=prisma/prisma.config.ts", "--from-config-datasource", "--to-schema", resolve("prisma/schema.prisma"), "--exit-code"],
        { DATABASE_URL: url }
      );
      expect(status, output).toBe(0);
    }, 60_000);

    it("keeps one address for one account, trimmed and in lower case", async () => {
      await user("u1", { email: "one@example.com" });
      await user("u2");
      await user("u3");
      await refused(user("u4", { email: "one@example.com" }), "User_email_key");
      await refused(user("u4", { email: "Two@example.com" }), "User_email_check");
      const spaces = Array.from({ length: 0x10000 }, (_, i) => String.fromCharCode(i)).filter((c) => c.trim() === "");
      expect(spaces.length).toBe(25);
      for (const c of spaces) for (const email of [`${c}two@example.com`, `two@example.com${c}`]) await refused(user("u4", { email }), "User_email_check");
      await refused(user("u4", { email: "" }), "User_email_check");
      await refused(user("u4", { email: " " }), "User_email_check");
    });

    it("allows one Personal per account, never a public one", async () => {
      await user("u1");
      await user("u2");
      await collection("p1", "u1", { isPersonal: true });
      await collection("p2", "u2", { isPersonal: true });
      await collection("c1", "u1");
      await collection("c2", "u1", { visibility: "public" });
      await refused(collection("p3", "u1", { isPersonal: true }), "Collection_userId_personal_key");
      await refused(db.query(`UPDATE "Collection" SET "visibility" = 'public' WHERE "id" = 'p1'`), "Collection_isPersonal_check");
    });

    it("ties a token to a collection exactly when its scope says so", async () => {
      await user("u1");
      await collection("c1", "u1");
      await token("t1", "u1");
      await token("t2", "u1", { scope: "collection", collectionId: "c1" });
      await token("t3", "u1", { scope: "collection", collectionId: "c1", role: "read_link" });
      await refused(token("t4", "u1", { collectionId: "c1" }), "ApiToken_scope_check");
      await refused(token("t4", "u1", { scope: "collection" }), "ApiToken_scope_check");
      await refused(token("t4", "u1", { role: "read_link" }), "ApiToken_read_link_check");
      // A live token keeps its collection, a revoked one outlives it
      await refused(db.query(`DELETE FROM "Collection" WHERE "id" = 'c1'`), "ApiToken_scope_check");
      await db.query(`UPDATE "ApiToken" SET "revokedAt" = now() WHERE "scope" = 'collection'`);
      await db.query(`DELETE FROM "Collection" WHERE "id" = 'c1'`);
      expect((await db.query(`SELECT count(*)::int AS n FROM "ApiToken" WHERE "collectionId" IS NULL`)).rows[0].n).toBe(3);
    });

    it("lets a login ask for a machine token only, and hold it only while it waits", async () => {
      await user("u1");
      await login("l1");
      await login("l2", { requestedScope: "collection", requestedCollectionId: "of-somebody-else" });
      await login("l3", { status: "approved", userId: "u1", token: bytes });
      await login("l4", { status: "denied", userId: "u1" });
      await refused(login("l5", { requestedRole: "read_link" }), "CliSession_requestedRole_check");
      await refused(login("l5", { requestedScope: "collection" }), "CliSession_requestedScope_check");
      await refused(login("l5", { requestedCollectionId: "c1" }), "CliSession_requestedScope_check");
      await refused(login("l5", { status: "approved" }), "CliSession_userId_check");
      await refused(login("l5", { userId: "u1" }), "CliSession_userId_check");
      await refused(db.query(`UPDATE "CliSession" SET "status" = 'collected' WHERE "id" = 'l3'`), "CliSession_token_check");
    });

    it("keeps items and versions in their bounds", async () => {
      await user("u1");
      await collection("c1", "u1");
      await item("i1", "c1", { repositoryPath: bytes });
      await item("i2", "c1", { kind: "skill" });
      await version("v1", "i1");
      await refused(item("i3", "c1", { kind: "skill", repositoryPath: bytes }), "Item_repositoryPath_check");
      await refused(item("i3", "nowhere"), "Item_collectionId_fkey");
      await refused(item("i3", "c1", { currentVersion: 0 }), "Item_currentVersion_check");
      await refused(version("v2", "i1"), "Version_itemId_number_key");
      await refused(version("v2", "i1", { number: 0 }), "Version_number_check");
      await refused(version("v2", "i1", { number: 2, size: -1 }), "Version_size_check");
      await refused(version("v2", "i1", { number: 2, fileCount: 0 }), "Version_size_check");
      await refused(db.query(`DELETE FROM "Collection" WHERE "id" = 'c1'`), "Item_collectionId_fkey");
    });

    it("reads a page of a collection from an index, without a sort", async () => {
      await user("u1");
      await collection("c1", "u1");
      await db.query(`INSERT INTO "Item" ("id", "collectionId", "kind", "name", "currentVersion", "updatedAt") SELECT 'i' || n, 'c1', 'instructions', 'n', 1, now() - n * interval '1 minute' FROM generate_series(1, 2000) n`);
      await db.query(`ANALYZE "Item"`);
      const { rows } = await db.query(`EXPLAIN SELECT * FROM "Item" WHERE "collectionId" = 'c1' ORDER BY "updatedAt" DESC, "id" LIMIT 50`);
      const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(plan).toContain("Item_collectionId_updatedAt_id_idx");
      expect(plan).not.toContain("Sort");
    });

    it("removes an account with everything it has, once its items are gone", async () => {
      await user("u1");
      await collection("c1", "u1");
      await item("i1", "c1");
      await version("v1", "i1");
      await token("t1", "u1", { scope: "collection", collectionId: "c1" });
      await login("l1", { status: "approved", userId: "u1", apiTokenId: "t1", token: bytes });
      await insert("Account", { id: "a1", userId: "u1", type: "oauth", provider: "github", providerAccountId: "1" });
      await insert("Session", { id: "s1", userId: "u1", tokenHash: "s", expires: now });
      await refused(db.query(`DELETE FROM "User"`), "Item_collectionId_fkey");
      await db.query(`DELETE FROM "Item"`);
      await db.query(`DELETE FROM "User"`);
      for (const table of Object.keys(contract.tables)) expect((await db.query(`SELECT 1 FROM "${table}"`)).rowCount, table).toBe(0);
    });

    it("has one Instance row", async () => {
      await insert("Instance", { id: "instance", keyCheck: bytes, signupOpen: false, startedAs: "fresh" });
      await refused(insert("Instance", { id: "other", keyCheck: bytes, signupOpen: false, startedAs: "fresh" }), "Instance_id_check");
      await refused(insert("Instance", { id: "instance", keyCheck: bytes, signupOpen: false, startedAs: "fresh" }), "Instance_pkey");
    });
  });

  /** Does something as a role that a policy keeps from some rows of a table. */
  async function restricted(table: string, sees: string, work: () => Promise<unknown>): Promise<void> {
    const role = `role_${randomBytes(4).toString("hex")}`;
    await db.query(`CREATE ROLE ${role}; GRANT ALL ON ALL TABLES IN SCHEMA public TO ${role}; ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY; CREATE POLICY part ON "${table}" TO ${role} USING (${sees}); SET ROLE ${role}`);
    try {
      await work();
    } finally {
      await db.query(`RESET ROLE; ALTER TABLE "${table}" DISABLE ROW LEVEL SECURITY; DROP POLICY part ON "${table}"; DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  }

  describe("the start", () => {
    it("serves nothing before a fresh start, and serves after it", async () => {
      await expect(checkInstance(db, one)).rejects.toMatchObject({ code: "not_started" });
      await freshStart(db, one, true);
      await checkInstance(db, one);
      const { rows } = await db.query(`SELECT "id", "signupOpen", "startedAs", "importReport" FROM "Instance"`);
      expect(rows).toEqual([{ id: "instance", signupOpen: true, startedAs: "fresh", importReport: null }]);
    });

    it("stops with another key, and with a stored test value of another text", async () => {
      await freshStart(db, one, true);
      await expect(checkInstance(db, two)).rejects.toMatchObject({ code: "wrong_key" });
      await checkInstance(db, both);
      await db.query(`UPDATE "Instance" SET "keyCheck" = $1`, [seal(one, "Instance.keyCheck", "instance", "something else")]);
      await expect(checkInstance(db, one)).rejects.toMatchObject({ code: "wrong_key" });
    });

    it("stops while an import has not finished", async () => {
      await insert("Instance", { id: "instance", keyCheck: sealKeyCheck(one), signupOpen: false, startedAs: "import" });
      await expect(checkInstance(db, one)).rejects.toMatchObject({ code: "import_unfinished" });
    });

    it("starts fresh in an empty database only, and never twice", async () => {
      await user("u1");
      await expect(freshStart(db, one, true)).rejects.toMatchObject({ code: "not_empty" });
      await db.query(`DELETE FROM "User"`);
      await freshStart(db, one, false);
      await expect(freshStart(db, two, false)).rejects.toMatchObject({ code: "not_empty" });
      await checkInstance(db, one);
    });

    it("starts in exactly the schema of version 5 only", async () => {
      expect(MIGRATIONS).toEqual(readdirSync(resolve("prisma/migrations"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort());
      const rename = (from: string, to: string) => `UPDATE "_prisma_migrations" SET migration_name = '${to}' WHERE migration_name = '${from}'`;
      const changes: [change: string, back: string][] = [
        [`CREATE TABLE "Retained" (id text)`, `DROP TABLE "Retained"`],
        [`CREATE TABLE "Retained" ()`, `DROP TABLE "Retained"`],
        [`ALTER TABLE "User" ADD COLUMN "extra" text`, `ALTER TABLE "User" DROP COLUMN "extra"`],
        [`ALTER TYPE "ItemKind" RENAME VALUE 'mcp' TO 'other'`, `ALTER TYPE "ItemKind" RENAME VALUE 'other' TO 'mcp'`],
        [`ALTER TABLE "User" ALTER COLUMN "name" TYPE integer USING NULL`, `ALTER TABLE "User" ALTER COLUMN "name" TYPE text`],
        [`ALTER TABLE "Version" ALTER COLUMN "note" TYPE text USING NULL`, `ALTER TABLE "Version" ALTER COLUMN "note" TYPE bytea USING NULL`],
        [`CREATE TYPE "Extra" AS ENUM ('a')`, `DROP TYPE "Extra"`],
        [rename("0_init", "20990101_other"), rename("20990101_other", "0_init")],
      ];
      for (const [change, back] of changes) {
        await db.query(change);
        await expect(freshStart(db, one, true), change).rejects.toMatchObject({ code: "unknown_schema" });
        await db.query(back);
      }
      await freshStart(db, one, true);
    });

    it("does not take hidden rows for an empty database", async () => {
      await user("hidden");
      await restricted("User", `id <> 'hidden'`, () => expect(freshStart(db, one, true)).rejects.toMatchObject({ code: "unknown_schema" }));
      expect((await db.query(`SELECT FROM "Instance"`)).rowCount).toBe(0);
    });

    it("waits for nobody: a second start at the same time is refused", async () => {
      await withClient(url, async (other) => {
        await db.query("SELECT pg_advisory_unlock_all()");
        expect(await lockTarget(other)).toBe(true);
        await expect(freshStart(db, one, true)).rejects.toMatchObject({ code: "busy" });
      });
    });
  });

  describe("rewrap", () => {
    /** One row in every table with sealed columns, all of them sealed with `keys`. */
    async function fill(keys: Keys) {
      const s = (column: SealedColumn, id: string, text: string) => seal(keys, column, id, text);
      await insert("Instance", { id: "instance", keyCheck: sealKeyCheck(keys), signupOpen: false, startedAs: "fresh", readyAt: now });
      await user("u1");
      await collection("c1", "u1", { repositoryRoot: s("Collection.repositoryRoot", "c1", "example/repo") });
      await collection("c2", "u1");
      await item("i1", "c1", { repositoryPath: s("Item.repositoryPath", "i1", "") });
      await version("v1", "i1", { archive: s("Version.archive", "v1", "zip"), manifest: s("Version.manifest", "v1", "{}"), note: s("Version.note", "v1", "First") });
      await version("v2", "i1", { number: 2, archive: s("Version.archive", "v2", "zip 2"), manifest: s("Version.manifest", "v2", "{ }") });
      await login("l1", { status: "approved", userId: "u1", token: s("CliSession.token", "l1", "lp_token") });
    }
    /** Every row, with the sealed columns opened. */
    async function plain(keys: Keys) {
      const out: Record<string, unknown[]> = {};
      for (const table of Object.keys(contract.tables)) {
        const { rows } = await db.query(`SELECT * FROM "${table}" ORDER BY 1`);
        out[table] = rows.map((row) => Object.fromEntries(Object.entries(row).map(([c, v]) => [c, Buffer.isBuffer(v) ? open(keys, `${table}.${c}` as SealedColumn, row.id, v).toString() : v])));
      }
      return out;
    }

    it("moves every sealed value to the new key and changes nothing else", async () => {
      await fill(one);
      const before = await plain(one);
      const done = await rewrap(db, both);
      expect(done).toEqual({ "Version.archive": 2, "Version.manifest": 2, "Version.note": 1, "Item.repositoryPath": 1, "Collection.repositoryRoot": 1, "CliSession.token": 1 });
      expect(Object.keys(done).length).toBe(SEALED_COLUMNS.length - 1);
      expect(await plain(two)).toEqual(before);
      await checkInstance(db, two);
      await expect(checkInstance(db, one)).rejects.toMatchObject({ code: "wrong_key" });
      expect(Object.values(await rewrap(db, two)).every((n) => n === 0)).toBe(true);
    });

    it("does not succeed while a policy hides a value from it", async () => {
      await fill(one);
      const before = await plain(one);
      await restricted("Version", `id <> 'v2'`, () => expect(rewrap(db, both)).rejects.toMatchObject({ code: "unknown_schema" }));
      await checkInstance(db, one);
      expect(await plain(both)).toEqual(before);
    });

    it("needs the old key while something still has it", async () => {
      await fill(one);
      await expect(rewrap(db, two)).rejects.toMatchObject({ code: "wrong_key" });
      await checkInstance(db, one);
    });

    it.each(sealing.rewrap.cases.map((c) => [c.found.join(" and ") || "nothing", c] as const))("ends as the contract says when the last look finds %s", async (_name, c) => {
      // `one` of the contract is the new key. A process with the old key alone writes right after the last value was sealed.
      await fill(one);
      if (!c.found.length) await db.query(`TRUNCATE "User" CASCADE`);
      const late = {
        query: async (text: string, values?: unknown[]) => {
          if (text.includes("count(*)") && text.includes('"Version"') && text.includes('"note"') && c.found.includes("two")) {
            await db.query(`UPDATE "Version" SET "note" = $1 WHERE "id" = 'v1'`, [seal(one, "Version.note", "v1", "Late")]);
          }
          return db.query(text, values);
        },
      } as unknown as pg.Client;
      const run = rewrap(late, both);
      if (c.success) await run;
      else await expect(run).rejects.toMatchObject({ code: "old_key_left" });
      if (c.keyCheck === "one") await checkInstance(db, two);
      else {
        await expect(checkInstance(db, two)).rejects.toMatchObject({ code: "wrong_key" });
        // Run it again: it does the rest
        await rewrap(db, both);
        await checkInstance(db, two);
        expect((await plain(two)).Version).toContainEqual(expect.objectContaining({ id: "v1", note: "Late" }));
      }
    });

    it("keeps what the server writes meanwhile", async () => {
      await fill(one);
      const racing = {
        query: async (text: string, values?: unknown[]) => {
          if (text.startsWith('UPDATE "Item"')) await db.query(`UPDATE "Item" SET "repositoryPath" = $1`, [seal(both, "Item.repositoryPath", "i1", "docs")]);
          return db.query(text, values);
        },
      } as unknown as pg.Client;
      expect((await rewrap(racing, both))["Item.repositoryPath"]).toBe(0);
      expect((await plain(two)).Item).toMatchObject([{ repositoryPath: "docs" }]);
    });

    it("runs alone, and gives the lock back", async () => {
      await fill(one);
      await db.query("SELECT pg_advisory_unlock_all()");
      await withClient(url, async (other) => {
        expect(await lockTarget(other)).toBe(true);
        await expect(rewrap(db, both)).rejects.toMatchObject({ code: "busy" });
        await checkInstance(db, one);
        await other.query("SELECT pg_advisory_unlock_all()");
        await rewrap(db, both);
        expect(await lockTarget(other)).toBe(true);
      });
    });

    it("leaves an import that did not finish alone", async () => {
      await fill(one);
      await db.query(`UPDATE "Instance" SET "readyAt" = NULL`);
      const before = (await db.query(`SELECT * FROM "Version" ORDER BY 1`)).rows;
      await expect(rewrap(db, both)).rejects.toMatchObject({ code: "import_unfinished" });
      expect((await db.query(`SELECT * FROM "Version" ORDER BY 1`)).rows).toEqual(before);
    });

    it("does not write over a test value that somebody else changed", async () => {
      await fill(one);
      const later = sealKeyCheck({ current: randomBytes(32) });
      const racing = {
        query: async (text: string, values?: unknown[]) => {
          if (text.startsWith('UPDATE "Instance"')) await db.query(`UPDATE "Instance" SET "keyCheck" = $1`, [later]);
          return db.query(text, values);
        },
      } as unknown as pg.Client;
      await expect(rewrap(racing, both)).rejects.toMatchObject({ code: "busy" });
      expect((await db.query(`SELECT "keyCheck" FROM "Instance"`)).rows[0].keyCheck.equals(later)).toBe(true);
    });

    it("stops at a value that does not open and leaves the test value alone", async () => {
      await fill(one);
      await db.query(`UPDATE "Version" SET "note" = "archive" WHERE "id" = 'v1'`);
      await expect(rewrap(db, both)).rejects.toThrow("sealed value does not open: Version.note v1");
      await checkInstance(db, one);
    });
  });
});

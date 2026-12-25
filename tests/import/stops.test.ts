// @vitest-environment node
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import example from "../../spec/migration/example.json";
import rules from "../../spec/migration/rules.json";
import { lockTarget } from "@/server/instance";
import { runImport } from "@/server/import/run";
import { readSettings, type ImportSettings } from "@/server/import/settings";
import { openZip } from "../../packages/core/src";
import { connect } from "@/server/import/source";
import { base, withSchema } from "../server/databases";
import { cleanUp, changed, copy, fill, KEYS, newFolder, newRows, rowsIn, settings, small, target, uploadFolder, using, usr1, usr2, type Sources } from "./fixture";

vi.setConfig({ testTimeout: 60_000 });

describe.runIf(base)("the import", () => {
  let sources: Sources;
  beforeAll(async () => {
    sources = await small();
  }, 120_000);
  afterAll(cleanUp, 120_000);

  /** The reason to stop. Nothing was written before it: no row and no file. */
  async function stopOf(run: ImportSettings, rows = 0): Promise<{ code: string; ids: string[]; message: string }> {
    const error = await runImport(run, KEYS).then(() => ({ code: "none" }), (e) => e);
    if (rows >= 0) expect(await rowsIn(run.target)).toBe(rows);
    expect(existsSync(run.exportFolder)).toBe(false);
    return error;
  }

  /** A role of its own, with this right on every table. */
  async function withRole(url: string, right: "SELECT" | "ALL", work: (owner: pg.Client, role: string, address: string) => Promise<void>): Promise<void> {
    const [role, key] = [`role_${randomBytes(4).toString("hex")}`, randomBytes(16).toString("hex")];
    await using(url, async (db) => {
      await db.query(`CREATE ROLE ${role} LOGIN PASSWORD '${key}'; GRANT ${right} ON ALL TABLES IN SCHEMA public TO ${role}`);
      try {
        await work(db, role, Object.assign(new URL(url), { username: role, password: key }).toString());
      } finally {
        await db.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
      }
    });
  }

  describe("the small example of the contract", () => {
    it("gives exactly the expected rows and counts", async () => {
      const run = settings(sources, await target());
      const report = await runImport(run, KEYS);
      const got = await newRows(run.target);
      const { report: counts, ...tables } = example.expected;
      const files = (v: Record<string, unknown>) => ({ ...v, text: openZip(v.archive as Buffer)[0].unpack(1000)!.toString(), file: JSON.parse(v.manifest as string).files[0].path });
      const rows: Record<string, Record<string, unknown>[]> = { ...got, Version: got.Version.map(files) };
      rows.Item = got.Item.map((i) => ({ ...i, file: rows.Version.find((v) => v.itemId === i.id)!.file }));
      for (const [table, want] of Object.entries(tables)) {
        const only = Object.keys(want[0]);
        const sorted = (list: Record<string, unknown>[]) => list.map((r) => Object.fromEntries(only.map((c) => [c, r[c]]))).sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));
        expect(sorted(rows[table]), table).toEqual(sorted(want));
      }
      expect(report).toMatchObject(counts);
    });

    it("goes on without the stores that the operator declared absent", async () => {
      const run = settings({ users: sources.users, app: "absent", blog: "absent", support: "absent" }, await target());
      const report = await runImport(run, KEYS);
      expect([report.rows.User, "BlogPost" in report.rows]).toEqual([3, false]);
      const names = openZip(readFileSync(join(run.exportFolder, "operator.zip"))).map((e) => e.name);
      expect(names).toEqual(["Team.jsonl", "TeamMember.jsonl", "TeamInvitation.jsonl", "TeamSSOConfig.jsonl", "uploads.jsonl"]);
    });
  });

  describe("stops before it writes anything", () => {
    it.each([
      ["nobody said anything about blog", { blog: undefined }],
      ["users is declared absent", { users: "absent" }],
      ["nobody said where users is", { users: undefined }],
      ["support does not answer", { support: "postgresql://postgres:postgres@127.0.0.1:1/postgres" }],
      ["app is a database that does not exist", { app: `${base}_missing` }],
      ["blog is no address", { blog: "somewhere" }],
      ["support is an empty schema", { support: base && withSchema(base, "nothing_here") }],
    ])("when %s", async (_name, change) => {
      expect((await stopOf(settings({ ...sources, ...change }, await target()))).code).toBe("source_unreachable");
    });

    it("and closes a connection that it cannot set up", async () => {
      const closed = vi.spyOn(pg.Client.prototype, "end");
      const query = vi.spyOn(pg.Client.prototype, "query").mockImplementationOnce(() => Promise.reject(new Error("no")));
      try {
        await expect(connect(base!)).rejects.toThrow("no");
        expect(closed).toHaveBeenCalledTimes(1);
      } finally {
        query.mockRestore();
        closed.mockRestore();
      }
    });

    it("when a store is another one, or one of another release", async () => {
      const last = "20261028190148_drop_device_tracking";
      const cases = [
        { ...sources, users: sources.app },
        { ...sources, blog: sources.support },
        await changed(sources, `DELETE FROM "_prisma_migrations" WHERE migration_name = '${last}'`),
        await changed(sources, `UPDATE "_prisma_migrations" SET migration_name = '20270101000000_later' WHERE migration_name = '${last}'`),
        await changed(sources, `UPDATE "_prisma_migrations" SET finished_at = NULL WHERE migration_name = '${last}'`),
        await changed(sources, `UPDATE "_prisma_migrations" SET rolled_back_at = now() WHERE migration_name = '${last}'`),
        await changed(sources, `DROP TABLE "_prisma_migrations"`),
        // One twice and another one missing: as many as there should be
        await changed(sources, `UPDATE "_prisma_migrations" SET migration_name = '0_init' WHERE migration_name = '20261028120000_recount_template_counters'`),
      ];
      const to = await target();
      for (const c of cases) expect((await stopOf(settings(c, to))).code).toBe("upgrade_first");
      // A failed try that was rolled back and done again is a finished migration
      const twice = await changed(sources, `INSERT INTO "_prisma_migrations" (id, checksum, migration_name, rolled_back_at) VALUES ('x', 'x', '${last}', now())`);
      await runImport(settings(twice, to), KEYS);
    });

    it("when a table, a column or an enum value has no rule, or a column is missing", async () => {
      const to = await target();
      for (const sql of [
        `CREATE TABLE "Notes" (id text)`,
        `CREATE TABLE "Notes" (); INSERT INTO "Notes" DEFAULT VALUES`,
        `ALTER TABLE "User" ADD COLUMN "extra" text`,
        `ALTER TABLE "User" DROP COLUMN "persona"`,
        `ALTER TYPE "TemplateType" ADD VALUE 'SOMETHING_NEW'`,
      ]) expect((await stopOf(settings(await changed(sources, sql), to))).code, sql).toBe("unknown_schema");
    });

    it("when the target has a row, is a source, or lacks the schema", async () => {
      const used = await target();
      await using(used, (db) => db.query(`INSERT INTO "VerificationToken" VALUES ('a', 'b', now())`));
      expect((await stopOf(settings(sources, used), 1)).code).toBe("target_not_empty");

      // The same database under another address
      const alias = new URL(sources.users);
      alias.hostname = alias.hostname === "localhost" ? "127.0.0.1" : "localhost";
      alias.searchParams.set("application_name", "other");
      expect((await stopOf(settings(sources, alias.toString()), -1)).code).toBe("target_not_empty");
      expect((await stopOf(settings({ ...sources, blog: sources.blog }, sources.blog), -1)).code).toBe("target_not_empty");

      const bare = await target();
      await using(bare, (db) => db.query(`DROP TABLE "Session"`));
      expect((await stopOf(settings(sources, bare), -1)).code).toBe("unknown_schema");
      const pushed = await target();
      await using(pushed, (db) => db.query(`DROP TABLE "_prisma_migrations"`));
      expect((await stopOf(settings(sources, pushed))).code).toBe("unknown_schema");
      for (const sql of [`ALTER TYPE "ItemKind" ADD VALUE 'future'`, `UPDATE "_prisma_migrations" SET migration_name = '20990101000000_later'`, `CREATE TABLE "Notes" (); INSERT INTO "Notes" DEFAULT VALUES`]) {
        const later = await target();
        await using(later, (db) => db.query(sql));
        expect((await stopOf(settings(sources, later))).code, sql).toBe("unknown_schema");
      }
    });

    it("when another import holds the lock", async () => {
      const to = await target();
      await using(to, async (db) => {
        expect(await lockTarget(db)).toBe(true);
        expect((await stopOf(settings(sources, to))).code).toBe("import_running");
      });
      await runImport(settings(sources, to), KEYS);
    });

    it("when a version number is out of range or used twice", async () => {
      const to = await target();
      const [item] = example.source.UserTemplate;
      for (const sql of [
        `UPDATE "UserTemplate" SET "currentVersion" = 0 WHERE id = '${item.id}'`,
        `UPDATE "UserTemplate" SET "currentVersion" = 2000000001 WHERE id = '${item.id}'`,
        `DROP INDEX "UserTemplateVersion_templateId_version_key"; UPDATE "UserTemplateVersion" SET version = 1 WHERE "templateId" = '${item.id}'`,
      ]) expect(await stopOf(settings(await changed(sources, sql), to)), sql).toMatchObject({ code: "version_number", ids: [item.id] });
    });

    it("when a row has no owner", async () => {
      const to = await target();
      const orphan = (table: string, constraint: string, set: string, row: string) =>
        changed(sources, `ALTER TABLE "${table}" DROP CONSTRAINT "${table}_${constraint}_fkey"; UPDATE "${table}" SET ${set} WHERE id = '${row}'`);
      const cases: [Awaited<ReturnType<typeof changed>>, string][] = [
        [await orphan("ApiToken", "userId", `"userId" = 'gone'`, "tok0000000000000000000001"), "tok0000000000000000000001"],
        [await orphan("UserTemplateVersion", "templateId", `"templateId" = 'gone'`, "ver000000000000000000101"), "ver000000000000000000101"],
      ];
      for (const [from, row] of cases) expect(await stopOf(settings(from, to))).toMatchObject({ code: "missing_owner", ids: [row] });
    });

    it("when a login names a token of another account", async () => {
      const from = await changed(sources, `UPDATE "CliSession" SET "userId" = '${usr2}' WHERE id = 'cli0000000000000000000001'`);
      expect(await stopOf(settings(from, await target()))).toMatchObject({ code: "handoff_owner_mismatch", ids: ["cli0000000000000000000001"] });
    });

    it("when accounts lose their only way to sign in, until the operator names their number", async () => {
      const signIn = { source: { mail: true, providers: ["github"], sso: false }, target: { mail: false, providers: ["github"] } };
      const to = await target();
      for (const acceptedLost of [null, 2, 4]) {
        const stop = await stopOf(settings(sources, to, { signIn, acceptedLost }));
        expect([stop.code, stop.ids.length]).toEqual(["sign_in_lost", 3]);
        expect(stop.message).not.toContain("@");
      }
      expect((await runImport(settings(sources, to, { signIn, acceptedLost: 3 }), KEYS)).sign_in_lost).toBe(3);
    });

    it("when two accounts share an address, which 4.x told apart by its capitals", async () => {
      const from = await changed(sources, `UPDATE "User" SET email = 'One@example.com' WHERE id = '${usr2}'`);
      expect(await stopOf(settings(from, await target()))).toMatchObject({ code: "sign_in_lost", ids: [usr1, usr2] });
    });

    it("when an uploaded file cannot be read", async () => {
      const to = await target();
      const linked = uploadFolder();
      symlinkSync("/etc/hosts", join(linked, "blog", "link"));
      const closed = uploadFolder();
      chmodSync(join(closed, "blog", "used.webp"), 0);
      for (const folder of [linked, ...(process.getuid?.() === 0 ? [] : [closed]), join(linked, "missing")]) {
        expect((await stopOf(settings(sources, to, { uploads: [{ root: "images", folder }] }))).code).toBe("source_unreachable");
      }
    });

    it("when the export folder exists already, also an empty one", async () => {
      const run = settings(sources, await target(), { exportFolder: newFolder() });
      await expect(runImport(run, KEYS)).rejects.toMatchObject({ code: "export_folder", message: "IMPORT_EXPORT_FOLDER exists already." });
      writeFileSync(join(run.exportFolder, "operator.zip"), "of another run");
      await expect(runImport(run, KEYS)).rejects.toMatchObject({ code: "export_folder", message: "IMPORT_EXPORT_FOLDER exists already." });
      expect(readFileSync(join(run.exportFolder, "operator.zip"), "utf8")).toBe("of another run");
      expect(await rowsIn(run.target)).toBe(0);
    });

    it("when somebody makes the export folder after the check", async () => {
      const run = settings(sources, await target());
      const made = runImport(run, KEYS, async (step) => { if (step === "planned") mkdirSync(run.exportFolder); });
      await expect(made).rejects.toMatchObject({ code: "export_folder", message: "IMPORT_EXPORT_FOLDER exists already." });
      expect([await rowsIn(run.target), readdirSync(run.exportFolder)]).toEqual([0, []]);
    });

    it("when the exports and the uploads would lie in each other", async () => {
      const to = await target();
      const folder = uploadFolder();
      const link = join(newFolder(), "link");
      symlinkSync(folder, link);
      const outer = join(newFolder(), "not", "there");
      for (const [uploads, exportFolder] of [
        [folder, join(folder, "exports")],
        [folder, join(link, "deep", "exports")],
        [link, join(folder, "blog", "exports")],
        [outer, outer],
        [join(outer, "uploads"), outer],
      ]) {
        const run = settings(sources, to, { uploads: [{ root: "images", folder: uploads }], exportFolder });
        await expect(runImport(run, KEYS), exportFolder).rejects.toMatchObject({ code: "export_folder", message: "IMPORT_EXPORT_FOLDER and the folder images of IMPORT_UPLOADS lie in each other." });
        expect(existsSync(exportFolder)).toBe(false);
      }
      expect(await rowsIn(to)).toBe(0);
      // A folder beside it, whose name only starts the same way
      await runImport(settings(sources, to, { uploads: [{ root: "images", folder }], exportFolder: `${folder}-exports` }), KEYS);
    });

    it("when a date has no text that ISO 8601 knows, in any table", async () => {
      const to = await target();
      const token = "tok0000000000000000000001";
      const { examples } = rules.source.dates;
      for (const { value } of examples.filter((e) => e.expect === "stop")) {
        const from = await changed(sources, `UPDATE "ApiToken" SET "revokedAt" = '${value}' WHERE id = '${token}'`);
        expect(await stopOf(settings(from, to)), value).toMatchObject({ code: "date_out_of_range", ids: [`ApiToken.revokedAt ${token}`] });
      }
      const several = await changed(sources,
        `UPDATE "User" SET "lastLoginAt" = 'infinity' WHERE id = '${usr2}'; UPDATE "UserTemplateVersion" SET "createdAt" = '-infinity' WHERE id = 'ver000000000000000000102';
         UPDATE "CliSession" SET "expiresAt" = 'infinity' WHERE id = 'cli0000000000000000000001';
         INSERT INTO "VerificationToken" VALUES ('a', 'b', 'infinity')`
      );
      expect((await stopOf(settings(several, to))).ids.sort()).toEqual([
        "CliSession.expiresAt cli0000000000000000000001", `User.lastLoginAt ${usr2}`, "UserTemplateVersion.createdAt ver000000000000000000102", "VerificationToken.expires",
      ]);
      const blog = await copy("blog", "blog_dates");
      await using(blog, (db) => fill(db, { BlogPost: [{ id: "post", status: "DRAFT", publishedAt: null }] }, true));
      await using(blog, (db) => db.query(`UPDATE "BlogPost" SET "publishedAt" = '-infinity'`));
      expect(await stopOf(settings({ ...sources, blog }, to))).toMatchObject({ code: "date_out_of_range", ids: ["BlogPost.publishedAt post"] });

      const [first, last] = examples.filter((e) => e.expect === "go").map((e) => e.value);
      const run = settings(await changed(sources, `UPDATE "ApiToken" SET "createdAt" = '${first}', "expiresAt" = '${last}' WHERE id = '${token}'`), to);
      await runImport(run, KEYS);
      const { rows } = await using(to, (db) => db.query(`SELECT ("createdAt" AT TIME ZONE 'UTC')::text AS a, ("expiresAt" AT TIME ZONE 'UTC')::text AS b, "revokedAt" AS c FROM "ApiToken" WHERE id = '${token}'`));
      expect(rows).toEqual([{ a: first, b: last, c: null }]);
    });

    it("when the only way in would be mail to a blank address", async () => {
      const from = await changed(sources, `UPDATE "User" SET email = '   ' WHERE id = '${usr1}'; INSERT INTO "Account" (id, "userId", type, provider, "providerAccountId") VALUES ('acc1', '${usr1}', 'oauth', 'github', '1')`);
      const signIn = { source: { mail: false, providers: ["github"], sso: false }, target: { mail: true, providers: [] } };
      const run = settings(from, await target(), { signIn });
      expect(await stopOf(run)).toMatchObject({ code: "sign_in_lost", ids: [usr1] });
      await runImport({ ...run, acceptedLost: 1 }, KEYS);
      expect((await newRows(run.target)).User.find((u) => u.id === usr1)).toMatchObject({ email: null, emailVerified: null });
    });

    it("when a reader may not see everything", async () => {
      const users = await copy("users_small", "users_reader");
      await withRole(users, "SELECT", async (db, role, address) => {
        await db.query(`REVOKE SELECT ON "_prisma_migrations" FROM ${role}`);
        const run = settings({ ...sources, users: address }, await target());
        expect(await stopOf(run)).toMatchObject({ code: "source_unreachable", message: "users cannot be read (42501)." });
        await db.query(`GRANT SELECT ON "_prisma_migrations" TO ${role}; REVOKE SELECT ON "Preference" FROM ${role}`);
        expect((await stopOf(run)).code).toBe("source_unreachable");
        await db.query(`GRANT SELECT ON "Preference" TO ${role}`);
        // A policy leaves out rows without an error, unless the reader asks for one
        await db.query(`ALTER TABLE "UserTemplateVersion" ENABLE ROW LEVEL SECURITY; CREATE POLICY part ON "UserTemplateVersion" TO ${role} USING (id <> 'ver000000000000000000102')`);
        expect(await stopOf(run)).toMatchObject({ code: "source_unreachable", message: "users cannot be read (42501)." });
        await db.query(`ALTER TABLE "UserTemplateVersion" DISABLE ROW LEVEL SECURITY`);
        await runImport(run, KEYS);
      });
    });

    it("when a policy hides the rows of the new database", async () => {
      const to = await target();
      await using(to, (db) => db.query(`INSERT INTO "User" (id, "updatedAt") VALUES ('hidden', now())`));
      await withRole(to, "ALL", async (db, role, address) => {
        await db.query(`ALTER TABLE "User" ENABLE ROW LEVEL SECURITY; CREATE POLICY part ON "User" TO ${role} USING (id <> 'hidden')`);
        expect(await stopOf(settings(sources, address), -1)).toMatchObject({ code: "unknown_schema", message: expect.stringContaining("this role may not read all of it") });
        expect(await rowsIn(to)).toBe(1);
      });
    });
  });

  it("stops when the new database does not take the last date", async () => {
    const run = settings(sources, await target());
    await using(run.target, (db) => db.query(`CREATE FUNCTION nothing() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'; CREATE TRIGGER t BEFORE UPDATE ON "Instance" FOR EACH ROW EXECUTE FUNCTION nothing()`));
    await expect(runImport(run, KEYS)).rejects.toMatchObject({ code: "comparison_failed", ids: ["Instance instance"] });
  });

  it("reports an old repository path that is over the limits, and keeps it in the export", async () => {
    const [, item, other] = example.source.UserTemplate;
    const long = "a".repeat(256);
    const deep = `${"b/".repeat(200)}${"ü".repeat(60)}/`.repeat(2);
    const from = await changed(sources, `UPDATE "UserTemplate" SET "repositoryPath" = CASE id WHEN '${item.id}' THEN '${long}' ELSE '${deep}' END WHERE id IN ('${item.id}', '${other.id}')`);
    const run = settings(from, await target());
    expect(await runImport(run, KEYS)).toMatchObject({ above_limit: 2 });
    expect(JSON.parse(readFileSync(join(run.exportFolder, "ids.json"), "utf8")).above_limit).toEqual([item.id, other.id].sort());
    const owner = openZip(readFileSync(join(run.exportFolder, "owners", `${item.userId}.zip`)));
    expect(owner.find((e) => e.name === "UserTemplate.jsonl")!.unpack(1_000_000)!.toString()).toContain(`"${long}"`);
  });
});

describe("the settings of the import", () => {
  const good = {
    DATABASE_OWNER_URL: "postgresql://localhost/new", IMPORT_USERS_URL: "postgresql://localhost/old", IMPORT_APP_URL: "absent", IMPORT_UPLOADS: "images=/data/uploads,blog=/data/blog=1",
    IMPORT_CUTOVER_AT: "2026-02-01T00:00:00Z", IMPORT_OLD_SIGN_IN: "mail,google,sso", IMPORT_NEW_SIGN_IN: "github", IMPORT_OLD_SIGN_UP: "open", IMPORT_EXPORT_FOLDER: "/tmp/x",
  };

  it("reads all of them", () => {
    expect(readSettings(good)).toEqual({
      tls: {},
      sources: { users: "postgresql://localhost/old", app: "absent", blog: undefined, support: undefined }, target: "postgresql://localhost/new",
      uploads: [{ root: "images", folder: "/data/uploads" }, { root: "blog", folder: "/data/blog=1" }], cutoverAt: "2026-02-01T00:00:00.000Z",
      signIn: { source: { mail: true, sso: true, providers: ["google"] }, target: { mail: false, sso: false, providers: ["github"] } },
      signupOpen: true, acceptedLost: null, exportFolder: "/tmp/x",
    });
    expect(readSettings({ ...good, IMPORT_UPLOADS: "absent", IMPORT_ACCEPT_LOST: "0", IMPORT_NEW_SIGN_IN: "none" })).toMatchObject({ uploads: [], acceptedLost: 0, signIn: { target: { mail: false, providers: [] } } });
    expect(readSettings({ ...good, DB_SSL: "true" }).tls).toEqual({ ssl: { rejectUnauthorized: true } });
    expect(() => readSettings({ ...good, DATABASE_OWNER_URL: `${good.DATABASE_OWNER_URL}?sslmode=disable`, DB_SSL: "true" })).toThrow(/^With DB_SSL=true, DATABASE_OWNER_URL may not have/);
    // The address of a source says it itself
    expect(readSettings({ ...good, IMPORT_USERS_URL: `${good.DATABASE_OWNER_URL}?sslmode=disable`, DB_SSL: "true" }).tls).toEqual({ ssl: { rejectUnauthorized: true } });
  });

  it.each([
    ["DATABASE_OWNER_URL", undefined], ["IMPORT_UPLOADS", undefined], ["IMPORT_UPLOADS", "/data/uploads"], ["IMPORT_UPLOADS", "a=/x,a=/y"], ["IMPORT_CUTOVER_AT", undefined],
    ["IMPORT_CUTOVER_AT", "2026-02-01T00:00:00"], ["IMPORT_CUTOVER_AT", "2026-02-01"], ["IMPORT_CUTOVER_AT", "2026-13-01T00:00:00Z"], ["IMPORT_CUTOVER_AT", "2026-02-31T00:00:00Z"], ["IMPORT_CUTOVER_AT", "2026-02-01T24:00:00Z"], ["IMPORT_OLD_SIGN_IN", undefined], ["IMPORT_OLD_SIGN_IN", "email"],
    ["IMPORT_NEW_SIGN_IN", "sso"], ["IMPORT_NEW_SIGN_IN", ""], ["IMPORT_OLD_SIGN_UP", "yes"], ["IMPORT_ACCEPT_LOST", "all"], ["IMPORT_ACCEPT_LOST", "-1"], ["IMPORT_EXPORT_FOLDER", undefined],
  ])("stops when %s is %s", (name, value) => {
    expect(() => readSettings({ ...good, [name]: value })).toThrow(name);
  });
});

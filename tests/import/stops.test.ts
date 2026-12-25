// @vitest-environment node
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import example from "../../spec/migration/example.json";
import { lockTarget } from "@/server/instance";
import { runImport } from "@/server/import/run";
import { readSettings, type ImportSettings } from "@/server/import/settings";
import { openZip } from "../../packages/core/src";
import { base } from "../server/databases";
import { cleanUp, changed, KEYS, newFolder, newRows, rowsIn, settings, small, target, uploadFolder, using, usr1, usr2, type Sources } from "./fixture";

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
      ["support is an empty schema", { support: `${base}?schema=nothing_here` }],
    ])("when %s", async (_name, change) => {
      expect((await stopOf(settings({ ...sources, ...change }, await target()))).code).toBe("source_unreachable");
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

    it("when the export folder holds something", async () => {
      const run = settings(sources, await target(), { exportFolder: newFolder() });
      writeFileSync(join(run.exportFolder, "operator.zip"), "of another run");
      await expect(runImport(run, KEYS)).rejects.toThrow("IMPORT_EXPORT_FOLDER is not empty");
      expect(readFileSync(join(run.exportFolder, "operator.zip"), "utf8")).toBe("of another run");
      expect(await rowsIn(run.target)).toBe(0);
    });
  });
});

describe("the settings of the import", () => {
  const good = {
    DATABASE_URL: "postgresql://localhost/new", IMPORT_USERS_URL: "postgresql://localhost/old", IMPORT_APP_URL: "absent", IMPORT_UPLOADS: "images=/data/uploads,blog=/data/blog=1",
    IMPORT_CUTOVER_AT: "2026-02-01T00:00:00Z", IMPORT_OLD_SIGN_IN: "mail,google,sso", IMPORT_NEW_SIGN_IN: "github", IMPORT_OLD_SIGN_UP: "open", IMPORT_EXPORT_FOLDER: "/tmp/x",
  };

  it("reads all of them", () => {
    expect(readSettings(good)).toEqual({
      sources: { users: "postgresql://localhost/old", app: "absent", blog: undefined, support: undefined }, target: "postgresql://localhost/new",
      uploads: [{ root: "images", folder: "/data/uploads" }, { root: "blog", folder: "/data/blog=1" }], cutoverAt: "2026-02-01T00:00:00.000Z",
      signIn: { source: { mail: true, sso: true, providers: ["google"] }, target: { mail: false, sso: false, providers: ["github"] } },
      signupOpen: true, acceptedLost: null, exportFolder: "/tmp/x",
    });
    expect(readSettings({ ...good, IMPORT_UPLOADS: "absent", IMPORT_ACCEPT_LOST: "0", IMPORT_NEW_SIGN_IN: "none" })).toMatchObject({ uploads: [], acceptedLost: 0, signIn: { target: { mail: false, providers: [] } } });
  });

  it.each([
    ["DATABASE_URL", undefined], ["IMPORT_UPLOADS", undefined], ["IMPORT_UPLOADS", "/data/uploads"], ["IMPORT_UPLOADS", "a=/x,a=/y"], ["IMPORT_CUTOVER_AT", undefined],
    ["IMPORT_CUTOVER_AT", "2026-02-01T00:00:00"], ["IMPORT_CUTOVER_AT", "2026-02-01"], ["IMPORT_CUTOVER_AT", "2026-13-01T00:00:00Z"], ["IMPORT_CUTOVER_AT", "2026-02-31T00:00:00Z"], ["IMPORT_CUTOVER_AT", "2026-02-01T24:00:00Z"], ["IMPORT_OLD_SIGN_IN", undefined], ["IMPORT_OLD_SIGN_IN", "email"],
    ["IMPORT_NEW_SIGN_IN", "sso"], ["IMPORT_NEW_SIGN_IN", ""], ["IMPORT_OLD_SIGN_UP", "yes"], ["IMPORT_ACCEPT_LOST", "all"], ["IMPORT_ACCEPT_LOST", "-1"], ["IMPORT_EXPORT_FOLDER", undefined],
  ])("stops when %s is %s", (name, value) => {
    expect(() => readSettings({ ...good, [name]: value })).toThrow(name);
  });
});

// @vitest-environment node
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import example from "../../spec/migration/example.json";
import { checkInstance } from "@/server/instance";
import { runImport, type ImportStep } from "@/server/import/run";
import type { ImportSettings } from "@/server/import/settings";
import { base, database, logins, operate, serverOf, withClient } from "../server/databases";
import { cleanUp, KEYS, newRows, rowsIn, settings, small, target, uploadFolder, using, type Sources } from "./fixture";

vi.setConfig({ testTimeout: 60_000 });

describe.runIf(base)("the import", () => {
  let sources: Sources;
  beforeAll(async () => {
    sources = await small();
  }, 120_000);
  afterAll(cleanUp, 120_000);

  const interrupted = (at: ImportStep) => async (step: ImportStep) => {
    if (step === at) throw new Error("interrupted");
  };

  describe("can be run again", () => {
    it.each(["planned", "exported", "written"] as const)("after it was interrupted when it had %s", async (at) => {
      const run = settings(sources, await target());
      await expect(runImport(run, KEYS, interrupted(at))).rejects.toThrow("interrupted");
      expect((await rowsIn(run.target)) > 0).toBe(at === "written");
      await using(run.target, (db) => expect(checkInstance(db, KEYS)).rejects.toMatchObject({ code: at === "written" ? "import_unfinished" : "not_started" }));

      const next = settings(sources, at === "written" ? await target() : run.target);
      if (at === "written") expect((await runImport(settings(sources, run.target), KEYS).catch((e) => e)).code).toBe("target_not_empty");
      await runImport(next, KEYS);
      await using(next.target, (db) => checkInstance(db, KEYS));
    });

    it("after the database refused a row: then it has none", async () => {
      const run = settings(sources, await target());
      await using(run.target, (db) => db.query(`ALTER TABLE "Version" ADD CONSTRAINT "full" CHECK (number < 4)`));
      await expect(runImport(run, KEYS)).rejects.toMatchObject({ constraint: "full" });
      expect(await rowsIn(run.target)).toBe(0);
    });

    it("but not into a database that somebody uses", async () => {
      const run = settings(sources, await target());
      await runImport(run, KEYS);
      await using(run.target, (db) => db.query(`UPDATE "Item" SET name = 'Saved after the import' WHERE id = 'tpl0000000000000000000001'`));
      const again = settings(sources, run.target);
      expect((await runImport(again, KEYS).catch((e) => e)).code).toBe("target_not_empty");
      expect((await newRows(run.target)).Item.find((i) => i.id === "tpl0000000000000000000001")!.name).toBe("Saved after the import");
      await using(run.target, (db) => checkInstance(db, KEYS));
    });
  });

  describe("as a command", () => {
    const command = (name: string, env: Record<string, string>) => operate([name], env);
    const DATA_ENCRYPTION_KEY = "c1".repeat(32);

    const envOf = (run: ImportSettings) => ({
      ...logins(run.target), DATA_ENCRYPTION_KEY, IMPORT_USERS_URL: sources.users, IMPORT_APP_URL: sources.app, IMPORT_BLOG_URL: "absent", IMPORT_SUPPORT_URL: "absent",
      IMPORT_UPLOADS: `images=${uploadFolder()}`, IMPORT_CUTOVER_AT: "2026-02-01T00:00:00Z", IMPORT_OLD_SIGN_IN: "mail,github", IMPORT_NEW_SIGN_IN: "none", IMPORT_OLD_SIGN_UP: "closed",
      IMPORT_EXPORT_FOLDER: run.exportFolder,
    });
    const made = () => randomBytes(16).toString("hex");
    const enterWith = (address: string, key: string) => Object.assign(new URL(address), { password: key }).toString();
    /** An address that nobody answers. */
    const closed = () => Object.assign(new URL("postgresql://127.0.0.1:1/x"), { username: "name", password: made() }).toString();
    const tablesIn = async (url: string) => (await withClient(url, (db) => db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'"))).rowCount;

    it("leaves the login of the server alone when it refuses a database that is in use", async () => {
      const run = settings(sources, await database("in_use"));
      const env = envOf(run);
      expect(command("fresh", env)).toMatchObject({ status: 0, stderr: "" });
      const other = { ...env, DATABASE_URL: enterWith(serverOf(run.target).url, made()), IMPORT_ACCEPT_LOST: "3" };
      expect(command("fresh", other)).toMatchObject({ status: 1, stderr: expect.stringMatching(/^not_empty: /) });
      expect(command("import", other)).toMatchObject({ status: 1, stderr: expect.stringMatching(/^target_not_empty: /) });
      await withClient(env.DATABASE_URL, (db) => checkInstance(db, { current: Buffer.from(DATA_ENCRYPTION_KEY, "hex") }));
      // The same command with another password goes through where nothing refuses it
      expect(command("migrate", other)).toMatchObject({ status: 0 });
      await withClient(other.DATABASE_URL, async () => {});
    }, 60_000);

    it.each([
      ["the export folder is there already", "export_folder", (run: ImportSettings) => (mkdirSync(run.exportFolder), {})],
      ["a 4.x database does not answer", "source_unreachable", () => ({ IMPORT_USERS_URL: closed() })],
      ["a file of the uploads cannot be read", "source_unreachable", () => ({ IMPORT_UPLOADS: "images=/nowhere/at-all" })],
      ["accounts would lose their sign-in", "sign_in_lost", () => ({ IMPORT_ACCEPT_LOST: "" })],
    ] as const)("an import changes neither the login nor the database when %s", async (why, code, more) => {
      const run = settings(sources, await database(`stop_${why.replace(/\W/g, "").slice(0, 20)}`));
      const [{ login, url }, key] = [serverOf(run.target), made()];
      await withClient(run.target, (db) => db.query(`CREATE ROLE "${login.name}" LOGIN PASSWORD '${key}'`));
      const env = { ...envOf(run), IMPORT_ACCEPT_LOST: "3", DATABASE_URL: enterWith(serverOf(run.target).url, made()) };
      expect(command("import", { ...env, ...more(run) })).toMatchObject({ status: 1, stdout: "", stderr: expect.stringMatching(new RegExp(`^${code}: `)) });
      await withClient(enterWith(url, key), async () => {});
      expect(await tablesIn(run.target)).toBe(0);
    }, 60_000);

    it("says so when the database does not take the login of the owner", async () => {
      const env = envOf(settings(sources, await target()));
      const DATABASE_OWNER_URL = enterWith(env.DATABASE_OWNER_URL, made());
      for (const name of ["fresh", "import"]) expect(command(name, { ...env, DATABASE_OWNER_URL }).stderr, name).toMatch(/^The database does not take the login in DATABASE_OWNER_URL\..*troubleshooting\.md\n$/);
    }, 60_000);

    it("imports, changes the key, and prints counts only", async () => {
      const run = settings(sources, await target());
      const env = envOf(run);
      const stopped = command("import", env);
      expect([stopped.status, stopped.stdout, stopped.stderr.split("\n")]).toEqual([1, "", [
        "sign_in_lost: 3 accounts would lose their only way to sign in. The accepted number is not given.", ...example.source.User.map((u) => u.id), "",
      ]]);
      const done = command("import", { ...env, IMPORT_ACCEPT_LOST: "3" });
      expect(done.stderr).toBe("");
      expect(JSON.parse(done.stdout)).toMatchObject({ ready: true, report: { ...example.expected.report, sign_in_lost: 3 } });
      expect(command("fresh", env)).toMatchObject({ status: 1, stderr: "not_empty: This database has rows. A fresh start needs an empty one.\n" });

      const keys = { DATA_ENCRYPTION_KEY: "d2".repeat(32), DATA_ENCRYPTION_KEY_PREVIOUS: DATA_ENCRYPTION_KEY };
      expect(JSON.parse(command("rewrap", { ...env, ...keys }).stdout)).toMatchObject({ ready: true, sealedAgain: { "Version.archive": 13, "Version.note": 1 } });
      await using(run.target, (db) => checkInstance(db, { current: Buffer.from(keys.DATA_ENCRYPTION_KEY, "hex") }));
    }, 60_000);

    it("does not call an interrupted import ready when it changes the key", async () => {
      const run = settings(sources, await target());
      const old = { current: Buffer.from(DATA_ENCRYPTION_KEY, "hex") };
      await expect(runImport(run, old, interrupted("written"))).rejects.toThrow("interrupted");
      const before = await newRows(run.target, old);
      const env = { ...logins(run.target), DATA_ENCRYPTION_KEY: "d2".repeat(32), DATA_ENCRYPTION_KEY_PREVIOUS: DATA_ENCRYPTION_KEY };
      expect(command("rewrap", env)).toMatchObject({ status: 1, stdout: "", stderr: expect.stringMatching(/^import_unfinished: /) });
      expect(await newRows(run.target, old)).toEqual(before);
    }, 60_000);

    it("starts a new installation, and says nothing of a row or an address when the database fails", async () => {
      const url = await target();
      // Before it makes a table: the next one finds the database empty
      expect(command("fresh", { ...logins(url), DATA_ENCRYPTION_KEY, ALLOW_SIGNUP: "0" })).toMatchObject({ status: 1, stderr: "ALLOW_SIGNUP has to be true or false\n" });
      expect(command("fresh", { ...logins(url), DATA_ENCRYPTION_KEY, ALLOW_SIGNUP: "false" })).toMatchObject({ status: 0, stdout: '{\n  "ready": true\n}\n' });
      expect((await newRows(url, { current: Buffer.from(DATA_ENCRYPTION_KEY, "hex") })).Instance).toMatchObject([{ signupOpen: false, startedAs: "fresh" }]);
      expect(command("fresh", { ...logins(closed()), DATA_ENCRYPTION_KEY }).stderr).toMatch(/^LynxPrompt cannot connect to the database: nothing answers at the host and port in DATABASE_OWNER_URL\. [^:@/]+\n$/);
      expect(command("toString", {})).toMatchObject({ status: 1, stderr: "Name one command: fresh, import, migrate, rewrap, admin\n" });
      expect(command("fresh", { ...logins(url) }).stderr).toBe("DATA_ENCRYPTION_KEY is not set (openssl rand -hex 32)\n");
    }, 60_000);
  });
});

// @vitest-environment node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import example from "../../spec/migration/example.json";
import { checkInstance } from "@/server/instance";
import { runImport, type ImportStep } from "@/server/import/run";
import { base } from "../server/databases";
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
    const command = (name: string, env: Record<string, string>) =>
      spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", name], { encoding: "utf8", env: { PATH: process.env.PATH!, ...env } as unknown as NodeJS.ProcessEnv });
    const DATA_ENCRYPTION_KEY = "c1".repeat(32);

    it("imports, changes the key, and prints counts only", async () => {
      const run = settings(sources, await target());
      const env = {
        DATABASE_URL: run.target, DATA_ENCRYPTION_KEY, IMPORT_USERS_URL: sources.users, IMPORT_APP_URL: sources.app, IMPORT_BLOG_URL: "absent", IMPORT_SUPPORT_URL: "absent",
        IMPORT_UPLOADS: `images=${uploadFolder()}`, IMPORT_CUTOVER_AT: "2026-02-01T00:00:00Z", IMPORT_OLD_SIGN_IN: "mail,github", IMPORT_NEW_SIGN_IN: "none", IMPORT_OLD_SIGN_UP: "closed",
        IMPORT_EXPORT_FOLDER: run.exportFolder,
      };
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
      const env = { DATABASE_URL: run.target, DATA_ENCRYPTION_KEY: "d2".repeat(32), DATA_ENCRYPTION_KEY_PREVIOUS: DATA_ENCRYPTION_KEY };
      expect(command("rewrap", env)).toMatchObject({ status: 1, stdout: "", stderr: expect.stringMatching(/^import_unfinished: /) });
      expect(await newRows(run.target, old)).toEqual(before);
    }, 60_000);

    it("starts a new installation, and says nothing of a row or an address when the database fails", async () => {
      const url = await target();
      expect(command("fresh", { DATABASE_URL: url, DATA_ENCRYPTION_KEY, ALLOW_SIGNUP: "false" })).toMatchObject({ status: 0, stdout: '{\n  "ready": true\n}\n' });
      expect((await newRows(url, { current: Buffer.from(DATA_ENCRYPTION_KEY, "hex") })).Instance).toMatchObject([{ signupOpen: false, startedAs: "fresh" }]);
      expect(command("fresh", { DATABASE_URL: "postgresql://name:hidden@127.0.0.1:1/x", DATA_ENCRYPTION_KEY }).stderr).toMatch(/^failed \w*Error ECONNREFUSED\n$/);
      expect(command("toString", {})).toMatchObject({ status: 1, stderr: "Name one command: fresh, import, migrate, rewrap, admin\n" });
      expect(command("fresh", { DATABASE_URL: url }).stderr).toBe("DATA_ENCRYPTION_KEY is not set (openssl rand -hex 32)\n");
    }, 60_000);
  });
});

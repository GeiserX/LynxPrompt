// @vitest-environment node
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sealing from "../../spec/sealing.json";
import { checkInstance, lockTarget } from "@/server/instance";
import { seal } from "@/server/sealing";
import { compareDatabase, runImport } from "@/server/import/run";
import { makePlan } from "@/server/import/plan";
import { type ImportSettings } from "@/server/import/settings";
import { readSource } from "@/server/import/source";
import { openZip, writeZip } from "../../packages/core/src";
import { base } from "../server/databases";
import { cleanUp, changed, KEYS, settings, small, target, uploadFolder, using, usr1, usr2, type Sources } from "./fixture";

vi.setConfig({ testTimeout: 60_000 });

describe.runIf(base)("the import", () => {
  let sources: Sources;
  beforeAll(async () => {
    sources = await small();
  }, 120_000);
  afterAll(cleanUp, 120_000);

  describe("compares what it wrote", () => {
    const note = (row: string, text: string) => seal(KEYS, "Version.note", row, text);
    const v1 = "ver000000000000000000101";
    const v2 = "ver000000000000000000102";
    /** Repacks one file of a zip in the export folder. */
    const rewrite = (run: ImportSettings, name: string, work: (files: Record<string, Buffer>) => void) => {
      const path = join(run.exportFolder, name);
      const files = Object.fromEntries(openZip(readFileSync(path)).map((e) => [e.name!, e.unpack(1_000_000)!]));
      work(files);
      writeFileSync(path, writeZip(Object.entries(files).map(([p, data]) => ({ path: p, data, executable: false }))));
    };

    it.each<[string, string[], string | ((run: ImportSettings) => void) | [string, unknown[]]]>([
      ["two owners are swapped", ["Collection hie0000000000000000000002", "Collection hie0000000000000000000003"], `UPDATE "Collection" SET "userId" = CASE id WHEN 'hie0000000000000000000002' THEN '${usr2}' ELSE '${usr1}' END WHERE id IN ('hie0000000000000000000002', 'hie0000000000000000000003')`],
      ["two items are in each other's collection", ["Item tpl0000000000000000000001", "Item tpl0000000000000000000007"], `UPDATE "Item" a SET "collectionId" = b."collectionId" FROM "Item" b WHERE (a.id, b.id) IN (('tpl0000000000000000000001', 'tpl0000000000000000000007'), ('tpl0000000000000000000007', 'tpl0000000000000000000001'))`],
      ["two notes are swapped", [`Version ${v1}`, `Version ${v2}`], [`UPDATE "Version" SET note = CASE id WHEN '${v1}' THEN $1::bytea END WHERE id IN ('${v1}', '${v2}')`, [note(v1, "Second")]]],
      ["the sealed bytes of two notes are swapped", [`Version ${v1}`], `UPDATE "Version" SET note = (SELECT note FROM "Version" WHERE id = '${v2}') WHERE id = '${v1}'`],
      ["a file has other bytes", [`Version ${v1}`], [`UPDATE "Version" SET archive = $1 WHERE id = '${v1}'`, [seal(KEYS, "Version.archive", v1, writeZip([{ path: "AGENTS.md", data: Buffer.from("a"), executable: false }]))]]],
      ["a file has another mode", [`Version ${v1}`], [`UPDATE "Version" SET archive = $1 WHERE id = '${v1}'`, [seal(KEYS, "Version.archive", v1, writeZip([{ path: "AGENTS.md", data: Buffer.from("A"), executable: true }]))]]],
      ["a file has another name", [`Version ${v1}`], [`UPDATE "Version" SET archive = $1 WHERE id = '${v1}'`, [seal(KEYS, "Version.archive", v1, writeZip([{ path: "CLAUDE.md", data: Buffer.from("A"), executable: false }]))]]],
      ["a date is a millisecond off", [`Version ${v1}`], `UPDATE "Version" SET "createdAt" = "createdAt" + interval '1 ms' WHERE id = '${v1}'`],
      ["a token lives on", ["ApiToken tok0000000000000000000007"], `UPDATE "ApiToken" SET "revokedAt" = NULL WHERE id = 'tok0000000000000000000007'`],
      ["a linked account is missing", ["Account acc1"], `DELETE FROM "Account"`],
      ["there is a row too many", ["Session s1"], `INSERT INTO "Session" (id, "tokenHash", "userId", expires) VALUES ('s1', 'h', '${usr1}', now())`],
      ["the report says something else", ["Instance instance"], `UPDATE "Instance" SET "importReport" = jsonb_set("importReport", '{version_added}', '3')`],
      ["two variables are swapped", [`owners/${usr1}.zip`], (run) => rewrite(run, `owners/${usr1}.zip`, (files) => {
        const text = files["UserTemplateVersion.jsonl"].toString();
        expect(text).toContain('{\\"N\\": 1}');
        files["UserTemplateVersion.jsonl"] = Buffer.from(text.replace('{\\"N\\": 1}', "#").replace('{\\"N\\": 2}', '{\\"N\\": 1}').replace("#", '{\\"N\\": 2}'));
      })],
      ["two owner exports are swapped", [`owners/${usr1}.zip`, `owners/${usr2}.zip`], (run) => {
        const at = (n: string) => join(run.exportFolder, "owners", n);
        renameSync(at(`${usr1}.zip`), at("x"));
        renameSync(at(`${usr2}.zip`), at(`${usr1}.zip`));
        renameSync(at("x"), at(`${usr2}.zip`));
      }],
      ["an owner export is missing", [`owners/${usr2}.zip`], (run) => rmSync(join(run.exportFolder, "owners", `${usr2}.zip`))],
      ["an export has a file too many", ["operator.zip"], (run) => rewrite(run, "operator.zip", (files) => { files["More.jsonl"] = Buffer.alloc(0); })],
      ["there is an export too many", ["owners/more.zip"], (run) => writeFileSync(join(run.exportFolder, "owners", "more.zip"), "")],
      ["the list of ids is missing", ["ids.json"], (run) => rmSync(join(run.exportFolder, "ids.json"))],
      ["the list of ids names another row", ["ids.json"], (run) => {
        const path = join(run.exportFolder, "ids.json");
        const text = readFileSync(path, "utf8");
        const other = text.replace(/\d"/, 'x"');
        expect(other).not.toBe(text);
        writeFileSync(path, other);
      }],
      ["an uploaded file has other bytes", ["operator.zip"], (run) => rewrite(run, "operator.zip", (files) => { files["uploads/images/blog/used.webp"][0] ^= 1; })],
    ])("and fails when %s", async (_name, wrong, tamper) => {
      const from = await changed(sources, 
        `INSERT INTO "Account" (id, "userId", type, provider, "providerAccountId") VALUES ('acc1', '${usr1}', 'oauth', 'github', '1');
         UPDATE "UserTemplateVersion" SET variables = jsonb_build_object('N', version) WHERE "templateId" = 'tpl0000000000000000000001'`
      );
      const run = settings(from, await target(), { uploads: [{ root: "images", folder: uploadFolder() }] });
      const error = await runImport(run, KEYS, async (step) => {
        if (step !== "written") return;
        if (typeof tamper === "function") tamper(run);
        else await using(run.target, (db) => (typeof tamper === "string" ? db.query(tamper) : db.query(...tamper)));
      }).then(() => null, (e) => e);
      expect(error).toMatchObject({ code: "comparison_failed" });
      expect(error.ids.sort()).toEqual(wrong.sort());
      await using(run.target, (db) => expect(checkInstance(db, KEYS)).rejects.toMatchObject({ code: "import_unfinished" }));
    });

    it("and opens nothing with another data key", async () => {
      const run = settings(sources, await target());
      await runImport(run, KEYS);
      const other = { current: Buffer.from(sealing.testKeys.two.hex, "hex") };
      const fresh = await target();
      const plan = await using(fresh, async (db) => {
        await lockTarget(db);
        return makePlan(await readSource(sources, db), KEYS.current, run);
      });
      await using(run.target, async (db) => {
        // Only the row that has its date now differs from the plan
        expect(await compareDatabase(db, plan, KEYS, false)).toEqual(["Instance instance"]);
        const wrong = await compareDatabase(db, plan, other, false);
        expect(wrong.filter((w) => w.startsWith("Version")).length).toBe(plan.versions.length);
        await expect(checkInstance(db, other)).rejects.toMatchObject({ code: "wrong_key" });
      });
    });
  });
});

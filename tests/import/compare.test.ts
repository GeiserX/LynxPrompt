// @vitest-environment node
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import example from "../../spec/migration/example.json";
import sealing from "../../spec/sealing.json";
import { checkInstance } from "@/server/instance";
import { seal } from "@/server/sealing";
import { runImport } from "@/server/import/run";
import { type ImportSettings } from "@/server/import/settings";
import { verifyImport } from "@/server/import/verify";
import { openZip, writeZip, ZipWriter } from "../../packages/core/src";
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
    /** One byte that a careless reader shows as U+FFFD, which is what the 4.x note holds. */
    const sealBytes = (row: string) => seal(KEYS, "Version.note", row, Buffer.from([0xff]));
    type Entries = [path: string, data: Buffer, executable?: boolean][];
    /** Repacks one file of a zip in the export folder. The other entries keep their order and their bytes. */
    const repack = (run: ImportSettings, name: string, work: (entries: Entries) => Entries) => {
      const path = join(run.exportFolder, name);
      const zip = new ZipWriter();
      const packed = work(openZip(readFileSync(path)).map((e) => [e.name!, e.unpack(1_000_000)!])).map(([p, data, executable = false]) => zip.file({ path: p, data, executable }));
      writeFileSync(path, Buffer.concat([...packed, zip.end()]));
    };
    const changing = (run: ImportSettings, name: string, file: string, work: (data: Buffer) => Buffer) => repack(run, name, (all) => all.map(([p, data]) => [p, p === file ? work(data) : data]));
    const prepared = async () => settings(
      await changed(sources,
        `INSERT INTO "Account" (id, "userId", type, provider, "providerAccountId") VALUES ('acc1', '${usr1}', 'oauth', 'github', '1');
         UPDATE "UserTemplateVersion" SET variables = jsonb_build_object('N', version) WHERE "templateId" = 'tpl0000000000000000000001';
         UPDATE "UserTemplateVersion" SET changelog = U&'\\FFFD', "createdBy" = U&'\\FFFD' WHERE id = '${v2}'`
      ),
      await target(), { uploads: [{ root: "images", folder: uploadFolder() }] }
    );

    it.each<[string, (entries: Entries) => Entries]>([["the same order", (all) => all], ["another order", (all) => all.reverse()]])("and does not mind a zip that was packed again in %s", async (_name, work) => {
      const run = await prepared();
      await runImport(run, KEYS, async (step) => {
        if (step === "written") for (const name of ["operator.zip", `owners/${usr1}.zip`]) repack(run, name, work);
      });
    });

    it.each<[string, string[], string | ((run: ImportSettings) => void) | [string, unknown[]]]>([
      ["two owners are swapped", ["Collection hie0000000000000000000002", "Collection hie0000000000000000000003"], `UPDATE "Collection" SET "userId" = CASE id WHEN 'hie0000000000000000000002' THEN '${usr2}' ELSE '${usr1}' END WHERE id IN ('hie0000000000000000000002', 'hie0000000000000000000003')`],
      ["two items are in each other's collection", ["Item tpl0000000000000000000001", "Item tpl0000000000000000000007"], `UPDATE "Item" a SET "collectionId" = b."collectionId" FROM "Item" b WHERE (a.id, b.id) IN (('tpl0000000000000000000001', 'tpl0000000000000000000007'), ('tpl0000000000000000000007', 'tpl0000000000000000000001'))`],
      ["two notes are swapped", [`Version ${v1}`, `Version ${v2}`], [`UPDATE "Version" SET note = CASE id WHEN '${v1}' THEN $1::bytea END WHERE id IN ('${v1}', '${v2}')`, [note(v1, "\ufffd")]]],
      ["the sealed bytes of two notes are swapped", [`Version ${v1}`], `UPDATE "Version" SET note = (SELECT note FROM "Version" WHERE id = '${v2}') WHERE id = '${v1}'`],
      ["a file has other bytes", [`Version ${v1}`], [`UPDATE "Version" SET archive = $1 WHERE id = '${v1}'`, [seal(KEYS, "Version.archive", v1, writeZip([{ path: "AGENTS.md", data: Buffer.from("a"), executable: false }]))]]],
      ["a file has another mode", [`Version ${v1}`], [`UPDATE "Version" SET archive = $1 WHERE id = '${v1}'`, [seal(KEYS, "Version.archive", v1, writeZip([{ path: "AGENTS.md", data: Buffer.from("A"), executable: true }]))]]],
      ["a file has another name", [`Version ${v1}`], [`UPDATE "Version" SET archive = $1 WHERE id = '${v1}'`, [seal(KEYS, "Version.archive", v1, writeZip([{ path: "CLAUDE.md", data: Buffer.from("A"), executable: false }]))]]],
      ["a date is a millisecond off", [`Version ${v1}`], `UPDATE "Version" SET "createdAt" = "createdAt" + interval '1 ms' WHERE id = '${v1}'`],
      ["a token lives on", ["ApiToken tok0000000000000000000007"], `UPDATE "ApiToken" SET "revokedAt" = NULL WHERE id = 'tok0000000000000000000007'`],
      ["a linked account is missing", ["Account acc1"], `DELETE FROM "Account"`],
      ["there is a row too many", ["Session s1"], `INSERT INTO "Session" (id, "tokenHash", "userId", expires) VALUES ('s1', 'h', '${usr1}', now())`],
      ["the report says something else", ["Instance instance"], `UPDATE "Instance" SET "importReport" = jsonb_set("importReport", '{version_added}', '3')`],
      ["two variables are swapped", [`owners/${usr1}.zip`], (run) => changing(run, `owners/${usr1}.zip`, "UserTemplateVersion.jsonl", (data) => {
        const text = data.toString();
        expect(text).toContain('{\\"N\\": 1}');
        return Buffer.from(text.replace('{\\"N\\": 1}', "#").replace('{\\"N\\": 2}', '{\\"N\\": 1}').replace("#", '{\\"N\\": 2}'));
      })],
      ["two owner exports are swapped", [`owners/${usr1}.zip`, `owners/${usr2}.zip`], (run) => {
        const at = (n: string) => join(run.exportFolder, "owners", n);
        renameSync(at(`${usr1}.zip`), at("x"));
        renameSync(at(`${usr2}.zip`), at(`${usr1}.zip`));
        renameSync(at("x"), at(`${usr2}.zip`));
      }],
      ["an owner export is missing", [`owners/${usr2}.zip`], (run) => rmSync(join(run.exportFolder, "owners", `${usr2}.zip`))],
      ["an export has a file too many", ["operator.zip"], (run) => repack(run, "operator.zip", (all) => [...all, ["More.jsonl", Buffer.alloc(0)]])],
      ["an export has a file too few", ["operator.zip"], (run) => repack(run, "operator.zip", (all) => all.filter(([p]) => p !== "Team.jsonl"))],
      ["an export has a line twice", [`owners/${usr1}.zip`], (run) => changing(run, `owners/${usr1}.zip`, "User.jsonl", (data) => Buffer.concat([data, data]))],
      ["an entry of the uploads list says more", ["operator.zip"], (run) => changing(run, "operator.zip", "uploads.jsonl", (data) => Buffer.from(data.toString().replace("{", '{"id":"wrong",')))],
      ["a name stands twice in a line", [`owners/${usr1}.zip`], (run) => changing(run, `owners/${usr1}.zip`, "User.jsonl", (data) => Buffer.from(data.toString().replace("{", '{"id":"wrong",')))],
      ["a note is no UTF-8", [`Version ${v2}`], [`UPDATE "Version" SET note = $1 WHERE id = '${v2}'`, [sealBytes(v2)]]],
      ["an export is no UTF-8", [`owners/${usr1}.zip`], (run) => changing(run, `owners/${usr1}.zip`, "UserTemplateVersion.jsonl", (data) => {
        const at = data.indexOf("\ufffd");
        expect(at).toBeGreaterThan(0);
        return Buffer.concat([data.subarray(0, at), Buffer.from([0xff]), data.subarray(at + 3)]);
      })],
      ["an export is no zip", ["operator.zip"], (run) => writeFileSync(join(run.exportFolder, "operator.zip"), "x")],
      ["there is an export too many", ["owners/more.zip"], (run) => writeFileSync(join(run.exportFolder, "owners", "more.zip"), "")],
      ["the list of ids is missing", ["ids.json"], (run) => rmSync(join(run.exportFolder, "ids.json"))],
      ["the list of ids cannot be read", ["ids.json"], (run) => {
        rmSync(join(run.exportFolder, "ids.json"));
        mkdirSync(join(run.exportFolder, "ids.json"));
      }],
      ["all owner exports are missing", example.source.User.map((u) => `owners/${u.id}.zip`), (run) => rmSync(join(run.exportFolder, "owners"), { recursive: true })],
      ["the list of ids names another row", ["ids.json"], (run) => {
        const path = join(run.exportFolder, "ids.json");
        const text = readFileSync(path, "utf8");
        const other = text.replace(/\d"/, 'x"');
        expect(other).not.toBe(text);
        writeFileSync(path, other);
      }],
      ["an uploaded file has other bytes", ["operator.zip"], (run) => changing(run, "operator.zip", "uploads/images/blog/used.webp", (data) => Buffer.concat([Buffer.from([data[0] ^ 1]), data.subarray(1)]))],
      ["an uploaded file has another mode", ["operator.zip"], (run) => repack(run, "operator.zip", (all) => all.map(([p, data]) => [p, data, p === "uploads/images/blog/used.webp"]))],
      ["an uploaded file has another name", ["operator.zip"], (run) => repack(run, "operator.zip", (all) => all.map(([p, data]) => [p.replace("used.webp", "other.webp"), data]))],
    ])("and fails when %s", async (_name, wrong, tamper) => {
      const run = await prepared();
      const error = await runImport(run, KEYS, async (step) => {
        if (step !== "written") return;
        if (typeof tamper === "function") tamper(run);
        else await using(run.target, (db) => (typeof tamper === "string" ? db.query(tamper) : db.query(...tamper)));
      }).then(() => null, (e) => e);
      expect(error).toMatchObject({ code: "comparison_failed" });
      expect(error.ids.sort()).toEqual(wrong.sort());
      await using(run.target, (db) => expect(checkInstance(db, KEYS)).rejects.toMatchObject({ code: "import_unfinished" }));
    });

    it("and counts the same shared places as the plan", async () => {
      const item = (n: number) => `tpl${String(n).padStart(22, "0")}`;
      const place = ".agents/skills/tidy-notes/SKILL.md";
      const run = settings(await changed(sources,
        // A skill and a plain file on its SKILL.md, and two collections whose id and path are one text when they are only joined
        `UPDATE "UserTemplate" SET visibility = 'PRIVATE', "isPublic" = false;
         UPDATE "UserTemplate" SET type = 'CUSTOM', "repositoryPath" = '${place}' WHERE id = '${item(3)}';
         UPDATE "UserTemplate" SET type = 'AGENT_SKILL', "repositoryPath" = NULL, content = E'---\\nname: tidy-notes\\ndescription: Tidies notes.\\n---\\n' WHERE id = '${item(4)}';
         INSERT INTO "Hierarchy" (id, "userId", name, "repositoryRoot", "updatedAt") VALUES ('a', '${usr1}', 'One', 'example/one', now()), ('a b', '${usr1}', 'Two', 'example/two', now());
         UPDATE "UserTemplate" SET "hierarchyId" = 'a', "repositoryPath" = 'b c/AGENTS.md' WHERE id = '${item(1)}';
         UPDATE "UserTemplate" SET "hierarchyId" = 'a b', "repositoryPath" = 'c/AGENTS.md' WHERE id = '${item(2)}'`
      ), await target());
      await runImport(run, KEYS);
      expect(JSON.parse(readFileSync(join(run.exportFolder, "ids.json"), "utf8")).place_shared).toEqual([item(3), item(4), item(7), item(10)]);
    });

    it("and opens nothing with another data key", async () => {
      const run = settings(sources, await target());
      await runImport(run, KEYS);
      const other = { current: Buffer.from(sealing.testKeys.two.hex, "hex") };
      await using(run.target, async (db) => {
        // Only the row that has its date now differs from the rules
        expect(await verifyImport(db, KEYS, run)).toEqual(["Instance instance"]);
        const { rows } = await db.query(`SELECT 'Version ' || id AS label FROM "Version"`);
        expect(await verifyImport(db, other, run)).toEqual(expect.arrayContaining(rows.map((r) => r.label)));
        await expect(checkInstance(db, other)).rejects.toMatchObject({ code: "wrong_key" });
      });
    });
  });
});

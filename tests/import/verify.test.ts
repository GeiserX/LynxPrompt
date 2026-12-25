// @vitest-environment node
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { open, seal, SEALED_COLUMNS, type SealedColumn } from "@/server/sealing";
import type { Upload } from "@/server/import/files";
import type { Plan } from "@/server/import/plan";
import { runImport } from "@/server/import/run";
import type { ImportSettings } from "@/server/import/settings";
import { verifyImport } from "@/server/import/verify";
import { openZip, writeZip, ZipWriter } from "../../packages/core/src";
import { base } from "../server/databases";
import { again, cleanUp, full, hie, KEYS, tok, tpl, u1, u2, using, ver } from "./fixture";

vi.setConfig({ testTimeout: 60_000 });

// What a mistake in the planning or in the writing would give: the comparison has to find it without either of them.
const mistake = vi.hoisted(() => ({ plan: (_: Plan) => {}, uploads: (_: Upload[]) => {} }));
vi.mock("@/server/import/plan", async (original) => {
  const real = await original<typeof import("@/server/import/plan")>();
  return { ...real, makePlan: (...args: Parameters<typeof real.makePlan>) => { const plan = real.makePlan(...args); mistake.plan(plan); return plan; } };
});
vi.mock("@/server/import/files", async (original) => {
  const real = await original<typeof import("@/server/import/files")>();
  return { ...real, readUploads: (...args: Parameters<typeof real.readUploads>) => { const list = real.readUploads(...args); mistake.uploads(list); return list; } };
});

describe.runIf(base)("the comparison", () => {
  let run: ImportSettings;
  beforeAll(async () => {
    run = await full();
    await runImport(run, KEYS, async (step) => { if (step === "written") throw new Error("interrupted"); }).catch((e) => expect(e.message).toBe("interrupted"));
  }, 120_000);
  afterAll(cleanUp, 120_000);

  const version = (plan: Plan, id: string) => plan.versions.find((v) => v.id === id || (v.itemId === id && v.number === 1))!;
  const row = (plan: Plan, table: keyof Plan["rows"], id: string) => plan.rows[table].find((r) => r.id === id)!;
  const swap = <T extends object>(a: T, b: T, key: keyof T) => ([a[key], b[key]] = [b[key], a[key]]);
  const swapExports = (plan: Plan, file: string) => swap(plan.owners.get(u1)!, plan.owners.get(u2)!, file);

  it.each<[string, (string | RegExp)[], { plan?: (plan: Plan) => void; uploads?: (list: Upload[]) => void }]>([
    ["a size counts characters", [`Version ${ver(4)}`, /^Version \w{32}$/, `Version ${ver(10)}`, `Version ${ver(11)}`], { plan: (p) => p.versions.forEach((v) => (v.size = v.text.length)) }],
    ["the index of the uploads has other sizes", ["operator.zip"], { uploads: (list) => list.forEach((u) => (u.size += 1)) }],
    ["an upload was not listed", ["operator.zip"], { uploads: (list) => list.pop() }],
    ["two items of two owners are swapped", [`Item ${tpl(1)}`, `Item ${tpl(2)}`], { plan: (p) => swap(row(p, "Item", tpl(1)), row(p, "Item", tpl(2)), "collectionId") }],
    ["a public item stays private", [`Item ${tpl(4)}`], { plan: (p) => (row(p, "Item", tpl(4)).collectionId = hie(2)) }],
    ["an item whose name 4.x hid is public", [`Item ${tpl(9)}`], { plan: (p) => (row(p, "Item", tpl(9)).collectionId = row(p, "Item", tpl(8)).collectionId) }],
    ["a waiting token stays valid", [`ApiToken ${tok(5)}`], { plan: (p) => (row(p, "ApiToken", tok(5)).revokedAt = null) }],
    ["a version has the date of another one", [`Version ${ver(7)}`], { plan: (p) => (version(p, ver(7)).createdAt = version(p, ver(8)).createdAt) }],
    ["a note is lost", [`Version ${ver(2)}`], { plan: (p) => (version(p, ver(2)).note = null) }],
    ["line ends are changed", [`Version ${ver(4)}`], { plan: (p) => (version(p, ver(4)).text = version(p, ver(4)).text.replace("\r\n", "\n")) }],
    ["a repaired version is missing", [/^Version /], { plan: (p) => p.versions.splice(p.versions.findIndex((v) => v.itemId === tpl(9) && v.number === 4), 1) }],
    ["the folder of an item is lost", [`Item ${tpl(1)}`], { plan: (p) => (row(p, "Item", tpl(1)).repositoryPath = null) }],
    ["an item without a place is not counted", ["ids.json", "Instance instance"], { plan: (p) => { p.ids.place_not_allowed.pop(); p.report.place_not_allowed -= 1; } }],
    ["an item that shares its place is not counted", ["ids.json", "Instance instance"], { plan: (p) => { p.ids.place_shared.pop(); p.report.place_shared -= 1; } }],
    ["a count is one too low", ["Instance instance"], { plan: (p) => (p.report.kind_not_kept -= 1) }],
    ["a count and its ids both miss one", ["ids.json", "Instance instance"], { plan: (p) => (p.report.above_limit = p.ids.above_limit.splice(0, p.ids.above_limit.length - 1).length) }],
    ["rows are exported to another owner", [`owners/${u1}.zip`, `owners/${u2}.zip`], { plan: (p) => swapExports(p, "UserTemplateVersion.jsonl") }],
    ["a JSON null is exported as an SQL NULL", [`owners/${u2}.zip`], { plan: (p) => { p.owners.get(u2)!["UserTemplateVersion.jsonl"] = p.owners.get(u2)!["UserTemplateVersion.jsonl"].replace('{"jsonText":"null"}', "null"); } }],
    ["a long number is exported rounded", [`owners/${u1}.zip`], { plan: (p) => { p.owners.get(u1)!["WizardDraft.jsonl"] = p.owners.get(u1)!["WizardDraft.jsonl"].replace("9007199254740993", "9007199254740992"); } }],
  ])("finds that %s", async (_name, wrong, spoil) => {
    let spoiled = false;
    mistake.plan = (plan) => { const before = JSON.stringify([plan, [...plan.owners]]); spoil.plan?.(plan); spoiled ||= JSON.stringify([plan, [...plan.owners]]) !== before; };
    mistake.uploads = (list) => { const before = JSON.stringify(list); spoil.uploads?.(list); spoiled ||= JSON.stringify(list) !== before; };
    try {
      const error = await runImport(await again(run), KEYS).then(() => ({ code: "none", ids: [] }), (e) => e);
      expect(spoiled).toBe(true);
      expect(error).toMatchObject({ code: "comparison_failed", ids: wrong.map((w) => (typeof w === "string" ? w : expect.stringMatching(w))) });
    } finally {
      mistake.plan = () => {};
      mistake.uploads = () => {};
    }
  });

  it("finds a change in any column of the new database", async () => {
    await using(run.target, async (db) => {
      expect(await verifyImport(db, KEYS, run)).toEqual([]);
      const { rows: checks } = await db.query(`SELECT conrelid::regclass::text AS t, conname AS c FROM pg_constraint WHERE contype = 'c' AND connamespace = 'public'::regnamespace`);
      for (const { t, c } of checks) await db.query(`ALTER TABLE ${t} DROP CONSTRAINT "${c}"`);
      await db.query("SET session_replication_role = replica");
      const { rows: columns } = await db.query(
        `SELECT c.relname AS t, a.attname AS c, a.atttypid::regtype::text AS type, y.typtype = 'e' AS enum FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_type y ON y.oid = a.atttypid
         WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relname <> '_prisma_migrations' AND a.attnum > 0 ORDER BY 1, 2`
      );
      const seen: string[] = [];
      for (const { t, c, type, enum: isEnum } of columns) {
        if (!(await db.query(`SELECT FROM "${t}"`)).rowCount) continue;
        const { rows: [old] } = await db.query(`SELECT id, "${c}" AS value FROM "${t}" ORDER BY "${c}" IS NULL, id LIMIT 1`);
        const { sql, value } = await other(db, { t, c, type, isEnum, ...old });
        await db.query("BEGIN");
        await db.query(`UPDATE "${t}" SET "${c}" = ${sql} WHERE id = $1`, [old.id, ...(value === undefined ? [] : [value])]);
        const want = c === "id" ? [`${t} ${old.id}`, `${t} ${old.id}x`] : [`${t} ${old.id}`];
        expect((await verifyImport(db, KEYS, run)).sort(), `${t}.${c}`).toEqual(want);
        await db.query("ROLLBACK");
        seen.push(`${t}.${c}`);
      }
      expect(new Set(seen.map((s) => s.split(".")[0]))).toEqual(new Set(["Account", "ApiToken", "Collection", "Instance", "Item", "User", "Version"]));
      expect(await verifyImport(db, KEYS, run)).toEqual([]);
    });
  }, 300_000);

  /** Another value of the same type, as SQL. A sealed value is sealed again, so that it still opens. */
  async function other(db: pg.Client, { t, c, type, isEnum, id, value }: { t: string; c: string; type: string; isEnum: boolean; id: string; value: unknown }): Promise<{ sql: string; value?: unknown }> {
    const sealed = SEALED_COLUMNS.find((s) => s === `${t}.${c}`) as SealedColumn | undefined;
    if (sealed) {
      const plain = value === null ? Buffer.from("x") : open(KEYS, sealed, id, value as Buffer);
      const next = c === "archive" ? writeZip(openZip(plain).map((e) => ({ path: e.name!, data: Buffer.concat([e.unpack(10_000_000)!, Buffer.from("x")]), executable: false }))) : Buffer.concat([plain, Buffer.from("x")]);
      return { sql: "$2", value: seal(KEYS, sealed, id, next) };
    }
    if (isEnum) return { sql: `$2::${type}`, value: (await db.query(`SELECT e::text AS e FROM unnest(enum_range(NULL::${type})) e WHERE e::text IS DISTINCT FROM $1`, [value])).rows[0].e };
    if (type.startsWith("timestamp")) return { sql: `coalesce("${c}" + interval '1 ms', now())` };
    if (type === "text") return { sql: `coalesce("${c}", '') || 'x'` };
    return { sql: { boolean: `NOT "${c}"`, integer: `"${c}" + 1`, jsonb: `"${c}" || '{"more": 1}'` }[type]! };
  }

  it("finds a change in any column of the exports", async () => {
    const zips = ["operator.zip", ...readdirSync(join(run.exportFolder, "owners")).map((n) => `owners/${n}`)].map((name) => {
      const data = readFileSync(join(run.exportFolder, name));
      const files = openZip(data).map((e) => ({ path: e.name!, data: e.unpack(10_000_000)!, executable: false }));
      // Every column of the first row that has a value there
      const cases = files.filter((f) => f.path.endsWith(".jsonl") && f.data.length).flatMap((f) => {
        const rows = f.data.toString("utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as Record<string, unknown>);
        return Object.keys(rows[0]).map((column) => ({ file: f.path, column, at: Math.max(0, rows.findIndex((r) => r[column] !== null)), rows }));
      });
      return { name, data, files, cases };
    });
    const different = (value: unknown): unknown =>
      typeof value === "string" ? `${value}x` : typeof value === "number" ? value + 1 : typeof value === "boolean" ? !value : Array.isArray(value) ? [...value].reverse() : value === null ? "x" : { jsonText: `${(value as { jsonText: string }).jsonText} ` };
    const rounds = Math.max(...zips.map((z) => z.cases.length));
    expect(rounds).toBeGreaterThan(80);
    await using(run.target, async (db) => {
      // One change in every zip at a time: each zip is named or not by itself
      for (let i = 0; i < rounds; i++) {
        const now = zips.filter((z) => z.cases[i]);
        for (const { name, files, cases } of now) {
          const { file, column, at, rows } = cases[i];
          const text = rows.map((r, n) => `${JSON.stringify(n === at ? { ...r, [column]: different(r[column]) } : r)}\n`).join("");
          const zip = new ZipWriter();
          writeFileSync(join(run.exportFolder, name), Buffer.concat([...files.map((f) => zip.file(f.path === file ? { ...f, data: Buffer.from(text) } : f)), zip.end()]));
        }
        expect((await verifyImport(db, KEYS, run)).sort(), JSON.stringify(now.map((z) => [z.cases[i].file, z.cases[i].column]))).toEqual(now.map((z) => z.name).sort());
        for (const { name, data } of now) writeFileSync(join(run.exportFolder, name), data);
      }
      expect(await verifyImport(db, KEYS, run)).toEqual([]);
    });
  }, 300_000);
});

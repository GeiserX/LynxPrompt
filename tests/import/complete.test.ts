// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sealing from "../../spec/sealing.json";
import { publicRepositoryPath } from "@/lib/repository-path";
import { checkInstance } from "@/server/instance";
import { runImport } from "@/server/import/run";
import { importId } from "@/server/import/rules";
import type { ImportSettings } from "@/server/import/settings";
import { openZip } from "../../packages/core/src";
import * as reference from "../spec/reference";
import { base } from "../server/databases";
import {
  cleanUp, copy, CUTOVER, fill, FULL, FULL_APP, FULL_BLOG, FULL_SUPPORT, hie, KEYS, LARGE, newRows, prepare, rawRows, settings, SKILL, STORES, tableRules,
  tok, tpl, u1, u2, u3, u4, u5, uploadFolder, UPLOADS, using, ver, type Rows,
} from "./fixture";

// A date of 4.x has no zone. Reading it as local time must not go unseen.
process.env.TZ = "America/New_York";
vi.setConfig({ testTimeout: 60_000 });

const newId = (what: "personal" | "public" | "version", from: string) => importId(KEYS.current, what, from);
const by = (rows: Record<string, unknown>[], key = "id") => Object.fromEntries(rows.map((r) => [r[key] as string, r]));
/** The files of a zip as this test reads them, by name. */
const unzip = (path: string) => Object.fromEntries(openZip(readFileSync(path), Infinity).map((e) => [e.name!, e.unpack(10_000_000)!]));
const jsonLines = (data: Buffer) => data.toString("utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l));

describe.runIf(base)("a complete 4.x installation", () => {
  const sources = {} as Record<(typeof STORES)[number], string>;
  let run: ImportSettings;
  let report: Awaited<ReturnType<typeof runImport>>;
  let before: { rows: Rows; json: Record<string, string[]> };
  let after: Rows;

  const readAll = async () => {
    const all = await Promise.all(STORES.map((s) => rawRows(sources[s])));
    return { rows: Object.assign({}, ...all.map((a) => a.rows)) as Rows, json: Object.assign({}, ...all.map((a) => a.json)) as Record<string, string[]> };
  };

  beforeAll(async () => {
    await prepare();
    for (const [store, rows] of [["users", FULL], ["app", FULL_APP], ["blog", FULL_BLOG], ["support", FULL_SUPPORT]] as const) {
      sources[store] = await copy(store, `${store}_full`);
      await using(sources[store], (db) => fill(db, rows, true));
    }
    before = await readAll();
    const signIn = { source: { mail: true, providers: ["github", "google"], sso: false }, target: { mail: true, providers: ["github", "google"] } };
    run = settings(sources, await copy("new", "new_full"), { signIn, acceptedLost: 1, uploads: [{ root: "images", folder: uploadFolder() }], signupOpen: true });
    report = await runImport(run, KEYS);
    after = await newRows(run.target);
  }, 120_000);
  afterAll(cleanUp, 120_000);

  it("has a row in every table of 4.x, and leaves all of them as they were", async () => {
    expect(Object.keys(tableRules).filter((t) => !before.rows[t]?.length)).toEqual([]);
    expect(await readAll()).toEqual(before);
  });

  it("counts what happened", () => {
    expect(report).toEqual({
      rows: Object.fromEntries(Object.entries(before.rows).map(([t, rows]) => [t, rows.length])),
      kind_not_kept: 2, public_path_changed: 1, version_added: 5, pointer_differs: 2, root_as_name: 1, handoff_unresolved: 1, handoff_token_missing: 1,
      sign_in_lost: 1, unreachable_before: 1, address_shared: 2, above_limit: 4, passkey_accounts: 2,
    });
    expect(JSON.parse(readFileSync(join(run.exportFolder, "ids.json"), "utf8"))).toEqual({
      kind_not_kept: [tpl(5), tpl(7)], public_path_changed: [tpl(9)], root_as_name: [hie(2)], handoff_unresolved: [tok(5)], handoff_token_missing: ["cli3"],
      version_added: [tpl(5), tpl(6), tpl(8), tpl(9), tpl(10)], pointer_differs: [tpl(7), tpl(9)], sign_in_lost: [u4], unreachable_before: [u5], address_shared: [u3, u4],
      above_limit: [hie(3), u4, ver(5), newId("version", `${tpl(10)}:1`)].sort(), passkey_accounts: [u1, u2],
    });
  });

  it("opens for the server with its data key only", async () => {
    await using(run.target, async (db) => {
      await checkInstance(db, KEYS);
      await expect(checkInstance(db, { current: Buffer.from(sealing.testKeys.two.hex, "hex") })).rejects.toMatchObject({ code: "wrong_key" });
    });
    expect(after.Instance).toEqual([
      { id: "instance", keyCheck: sealing.keyCheck.plainText, signupOpen: true, startedAs: "import", readyAt: expect.any(String), importReport: JSON.parse(JSON.stringify(report)) },
    ]);
  });

  it("copies every column that tables.json copies unchanged", () => {
    let compared = 0;
    for (const [table, { end, fields }] of Object.entries(tableRules).filter(([, t]) => t.end === "copied")) {
      expect(end).toBe("copied");
      for (const old of before.rows[table]) {
        for (const [column, { to, how }] of Object.entries(fields)) {
          for (const place of [to].flat().filter((p) => /^[A-Z]\w+\.\w+$/.test(p))) {
            if (how && !/^Unchanged|^Never later|^All of it/.test(how)) continue;
            const [newTable, newColumn] = place.split(".");
            const row = by(after[newTable])[old.id as string];
            expect(row, `${place} ${old.id}`).toBeDefined();
            // Two rules of rules.json change these for some rows. They have a test of their own.
            if (place === "ApiToken.revokedAt" || place === "Version.createdAt") continue;
            expect(row[newColumn], `${place} ${old.id}`).toEqual(old[column]);
            compared++;
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(150);
  });

  it("gives accounts their address, role and right to publish", () => {
    expect(after.User.map((u) => [u.id, u.email, u.role, u.canPublish, u.emailVerified === null])).toEqual([
      [u1, "one@example.com", "user", true, false],
      [u2, "two@example.com", "admin", true, false],
      [u3, null, "user", false, true],
      [u4, null, "user", false, true],
      [u5, null, "user", false, true],
    ]);
    expect(after.Account.map((a) => a.id)).toEqual(["acc1", "acc2"]);
  });

  it("puts every item where it belongs, with its kind, file and folder", () => {
    const file = (item: string) => JSON.parse(after.Version.find((v) => v.itemId === item)!.manifest as string).files[0].path;
    expect(after.Item.map((i) => [i.id, i.collectionId, i.kind, file(i.id as string), i.repositoryPath, i.currentVersion])).toEqual([
      [tpl(1), hie(1), "instructions", "AGENTS.md", "packages/api", 1],
      [tpl(2), hie(2), "instructions", "AGENTS.md", "packages/api", 1],
      [tpl(3), newId("public", u2), "skill", "SKILL.md", null, 2],
      [tpl(4), newId("public", u2), "agent", "reviewer.md", "work/.claude/agents", 1],
      [tpl(5), newId("personal", u2), "instructions", "reviewer.toml", ".codex/agents", 1],
      [tpl(6), newId("personal", u1), "mcp", "mcp.json", ".cursor", 1],
      [tpl(7), newId("personal", u1), "instructions", `${tpl(7)}.txt`, null, 2],
      [tpl(8), newId("public", u1), "instructions", `${tpl(8)}.mdc`, null, 5],
      [tpl(9), hie(1), "instructions", "Plan-Birch.md", "work", 4],
      [tpl(10), newId("personal", u3), "instructions", `${tpl(10)}.txt`, null, 1],
    ]);
    const users = by(before.rows.User);
    const own = (what: "personal" | "public", user: string) => ({
      id: newId(what, user), userId: user, name: what === "personal" ? "Personal" : "Public", description: null, visibility: what === "personal" ? "private" : "public",
      isPersonal: what === "personal", repositoryRoot: null,
      createdAt: what === "public" ? CUTOVER : users[user].createdAt, updatedAt: what === "public" ? CUTOVER : users[user].updatedAt,
    });
    const made = after.Collection.filter((c) => !(c.id as string).startsWith("hie"));
    expect(by(made)).toEqual(by([...[u1, u2, u3, u4, u5].map((u) => own("personal", u)), own("public", u1), own("public", u2)]));
    expect(after.Collection.filter((c) => (c.id as string).startsWith("hie")).map((c) => [c.id, c.userId, c.visibility, c.isPersonal])).toEqual([
      [hie(1), u1, "private", false], [hie(2), u2, "private", false], [hie(3), u1, "private", false],
    ]);
  });

  it("shows nobody a file name that 4.x hid", () => {
    const open = new Set(after.Collection.filter((c) => c.visibility === "public").map((c) => c.id));
    const shown = after.Item.filter((i) => open.has(i.collectionId));
    expect(shown.length).toBe(3);
    for (const item of shown) {
      const old = by(before.rows.UserTemplate)[item.id as string] as { type: string; repositoryPath: string | null };
      const { path } = JSON.parse(after.Version.find((v) => v.itemId === item.id)!.manifest as string).files[0];
      expect(reference.nameWasPublic(old.type, publicRepositoryPath(old.repositoryPath), path, item.id as string), String(item.id)).toBe(true);
    }
  });

  it("keeps every version with its exact bytes, note, date, size and manifest", () => {
    const stored = by(before.rows.UserTemplateVersion);
    const templates = by(before.rows.UserTemplate);
    const added = {
      [newId("version", `${tpl(5)}:1`)]: [tpl(5), 1, 'name = "reviewer"\n', templates[tpl(5)].updatedAt],
      [newId("version", `${tpl(6)}:1`)]: [tpl(6), 1, templates[tpl(6)].content, templates[tpl(6)].updatedAt],
      [newId("version", `${tpl(8)}:5`)]: [tpl(8), 5, "", templates[tpl(8)].updatedAt],
      [newId("version", `${tpl(9)}:4`)]: [tpl(9), 4, "New text\n", "2026-01-03T10:00:00.008Z"],
      [newId("version", `${tpl(10)}:1`)]: [tpl(10), 1, LARGE, templates[tpl(10)].updatedAt],
    };
    expect(after.Version.map((v) => v.id).sort()).toEqual([...Object.keys(stored), ...Object.keys(added)].sort());
    for (const v of after.Version) {
      const old = stored[v.id as string];
      const [itemId, number, text, createdAt] = old ? [old.templateId, old.version, old.content, old.createdAt] : added[v.id as string];
      const data = Buffer.from(text as string, "utf8");
      expect([v.itemId, v.number, v.createdAt, v.note, v.size, v.fileCount], String(v.id)).toEqual([itemId, number, createdAt, old?.changelog ?? null, data.length, 1]);
      const [entry, ...more] = openZip(v.archive as Buffer);
      expect([more.length, entry.executable, entry.unpack(10_000_000)!.equals(data)], String(v.id)).toEqual([0, false, true]);
      expect(v.manifest).toBe(reference.canonicalManifest({ format: 1, files: [{ path: entry.name!, size: data.length, sha256: reference.sha256(data), executable: false }] }));
    }
    expect(after.Version.find((v) => v.id === ver(4))!.note).toBe("");
    expect(openZip(after.Version.find((v) => v.id === ver(4))!.archive as Buffer)[0].unpack(1000)!.toString()).toBe(SKILL);
    // What counts towards the limits of the account
    const counted = after.Version.filter((v) => after.Item.find((i) => i.id === v.itemId)!.collectionId === newId("personal", u3)).reduce((n, v) => n + Math.max(4096, v.size as number), 0);
    expect(counted).toBe(5_000_002);
  });

  it("keeps the tokens, and ends the ones that nobody may have", () => {
    expect(after.ApiToken.map((t) => [t.id, t.role, t.scope, t.collectionId, t.revokedAt])).toEqual([
      [tok(1), "read", "all", null, null],
      [tok(2), "write", "all", null, "2026-01-20T00:00:00.123Z"],
      [tok(3), "write", "all", null, null],
      [tok(4), "read", "all", null, CUTOVER],
      [tok(5), "write", "all", null, CUTOVER],
    ]);
    for (const table of ["Session", "VerificationToken", "CliSession"]) expect(after[table], table).toEqual([]);
  });

  it("gives each owner their own rows, and the operator the rest", () => {
    const owners = { UserTemplateVersion: "templateId", GeneratedFile: "projectId" } as Record<string, string>;
    const ownerOf = (table: string, row: Record<string, unknown>) => {
      if (table === "User") return row.id;
      if (owners[table]) return by(before.rows[table === "GeneratedFile" ? "Project" : "UserTemplate"])[row[owners[table]] as string].userId;
      return row.userId;
    };
    const goes = (table: string, to: string) => Object.values(tableRules[table].fields).some((f) => [f.to].flat().includes(to));
    const sorted = (rows: Record<string, unknown>[]) => [...rows].sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));
    expect(readdirSync(join(run.exportFolder, "owners")).sort()).toEqual([u1, u2, u3, u4, u5].map((u) => `${u}.zip`));

    let rowsSeen = 0;
    for (const user of [u1, u2, u3, u4, u5]) {
      const zip = unzip(join(run.exportFolder, "owners", `${user}.zip`));
      expect(Object.keys(zip).sort()).toEqual(Object.keys(tableRules).filter((t) => goes(t, "owner export")).map((t) => `${t}.jsonl`).sort());
      for (const [name, data] of Object.entries(zip)) {
        const table = name.replace(".jsonl", "");
        const want = before.rows[table].filter((r) => ownerOf(table, r) === user).map((r) => reference.exportRow(table, "owner export", r, before.json[table]));
        expect(jsonLines(data), `${user} ${table}`).toEqual(sorted(want));
        rowsSeen += want.length;
      }
    }
    expect(rowsSeen).toBe(Object.keys(tableRules).filter((t) => goes(t, "owner export")).reduce((n, t) => n + before.rows[t].length, 0));

    const zip = unzip(join(run.exportFolder, "operator.zip"));
    const tables = Object.keys(tableRules).filter((t) => goes(t, "operator export"));
    expect(Object.keys(zip).sort()).toEqual([...tables.map((t) => `${t}.jsonl`), "uploads.jsonl", ...Object.keys(UPLOADS).map((p) => `uploads/images/${p}`)].sort());
    for (const table of tables) {
      expect(jsonLines(zip[`${table}.jsonl`]), table).toEqual(sorted(before.rows[table].map((r) => reference.exportRow(table, "operator export", r, before.json[table]))));
    }
    expect(jsonLines(zip["uploads.jsonl"])).toEqual(Object.keys(UPLOADS).sort().map((path) => ({ root: "images", path, size: UPLOADS[path].length })));
    for (const [path, data] of Object.entries(UPLOADS)) expect(zip[`uploads/images/${path}`].equals(data), path).toBe(true);
  });

  it("keeps a JSON null apart from an SQL NULL, and every digit of a number", () => {
    const [one, two] = [u1, u2].map((u) => unzip(join(run.exportFolder, "owners", `${u}.zip`)));
    expect(jsonLines(one["UserTemplateVersion.jsonl"]).find((v) => v.id === ver(1)).variables).toEqual({ jsonText: '{"NAME": "one"}' });
    expect(jsonLines(two["UserTemplateVersion.jsonl"]).filter((v) => [ver(2), ver(3)].includes(v.id)).map((v) => v.variables)).toEqual([{ jsonText: "null" }, null]);
    expect(jsonLines(one["WizardDraft.jsonl"])[0].config).toEqual({ jsonText: '{"count": 9007199254740993}' });
    expect(jsonLines(one["UserTemplate.jsonl"])[0].tags).toEqual([expect.stringContaining(" b "), expect.stringContaining('"a", ')]);
    expect(jsonLines(one["User.jsonl"])[0].email).toBe(" One@example.com");
    expect(jsonLines(one["UserTemplate.jsonl"]).find((t) => t.id === tpl(7)).repositoryPath).toBe("dir\\CLAUDE.md");
  });

  it("exports no password, token or key, and keeps the files to the operator", () => {
    const folder = run.exportFolder;
    const zips = [join(folder, "operator.zip"), ...readdirSync(join(folder, "owners")).map((n) => join(folder, "owners", n))];
    for (const zip of zips) {
      for (const [name, data] of Object.entries(unzip(zip))) expect(data.includes("secret"), `${zip} ${name}`).toBe(false);
      expect(statSync(zip).mode & 0o777).toBe(0o600);
    }
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "ids.json")).mode & 0o777).toBe(0o600);
  });

  it("stores no content in the clear", async () => {
    await using(run.target, async (db) => {
      const { rows: tables } = await db.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`);
      let text = "";
      for (const { t } of tables) text += (await db.query(`SELECT "${t}"::text AS row FROM "${t}"`)).rows.map((r) => r.row).join("\n");
      expect(text).toContain("two@example.com");
      for (const clear of ["Note of one", "example/repo", "packages/api", "Plan-Birch", "Review."]) {
        expect(text.includes(Buffer.from(clear).toString("hex")), clear).toBe(false);
        expect(text.includes(clear), clear).toBe(false);
      }
    });
  });

  it("gives the same records and exports a second time", async () => {
    const again = { ...run, target: await copy("new", "new_again"), exportFolder: settings(sources, "").exportFolder };
    expect(await runImport(again, KEYS)).toEqual(report);
    const comparable = (rows: Rows) => ({
      ...rows,
      Instance: rows.Instance.map((i) => ({ ...i, readyAt: null })),
      Version: rows.Version.map((v) => ({ ...v, archive: openZip(v.archive as Buffer).map((e) => [e.name, e.executable, reference.sha256(e.unpack(10_000_000)!)]) })),
    });
    expect(comparable(await newRows(again.target))).toEqual(comparable(after));
    for (const name of ["operator.zip", ...readdirSync(join(run.exportFolder, "owners")).map((n) => join("owners", n))]) {
      expect(unzip(join(again.exportFolder, name)), name).toEqual(unzip(join(run.exportFolder, name)));
    }
    expect(existsSync(join(again.exportFolder, "ids.json"))).toBe(true);
  }, 60_000);
});

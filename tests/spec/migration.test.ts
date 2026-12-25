// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publicRepositoryPath } from "../../src/lib/repository-path";
import {
  addedVersionDate, checkSource, dateFits, exportRow, handoffs, importedFile, importId, knownPlace, mayGoOn, mayInstall, nameWasPublic, newAddresses, pathKey, readJson, repairVersions, ROOT, signInResult, staysPublic,
} from "./reference";

// The schemas of 4.x and `publicRepositoryPath` above. When they leave the
// tree, the importer keeps a copy of both: change this constant and the import.
const OLD_SCHEMAS = { folder: "prisma", names: ["users", "app", "blog", "support"] };

const types = readJson("migration/types.json");
const { tables } = readJson("migration/tables.json");
const rules = readJson("migration/rules.json");
const target = readJson("database.json").tables as Record<string, { columns: Record<string, { type: string; sealed?: boolean }> }>;
const testKey = (name: string) => Buffer.from(readJson("sealing.json").testKeys[name].hex, "hex");

type Block = { schema: string; name: string; lines: string[] };
function blocks(keyword: "model" | "enum"): Block[] {
  return OLD_SCHEMAS.names.flatMap((schema) => {
    const source = readFileSync(join(ROOT, OLD_SCHEMAS.folder, `schema-${schema}.prisma`), "utf8");
    return [...source.matchAll(new RegExp(`^${keyword} (\\w+) \\{\\n([\\s\\S]*?)^\\}`, "gm"))].map(([, name, body]) => ({
      schema, name, lines: body.split("\n").map((l) => l.replace(/\/\/.*/, "").trim()).filter((l) => l && !l.startsWith("@@")),
    }));
  });
}
const models = blocks("model");
const enums = blocks("enum");
const values = (name: string) => enums.filter((e) => e.name === name).map((e) => e.lines.map((l) => l.split(/\s+/)[0]));

describe("every table and column of 4.x has one end", () => {
  it("reads the schemas", () => {
    expect(models).toHaveLength(34);
    expect(new Set(models.map((m) => m.name)).size).toBe(34);
  });

  it("names every table once, in its schema", () => {
    expect(Object.keys(tables).sort()).toEqual(models.map((m) => m.name).sort());
    for (const m of models) expect(tables[m.name].schema, m.name).toBe(m.schema);
  });

  it.each(models.map((m) => [m.name, m] as const))("%s: every column has a rule and no rule is left over", (name, model) => {
    const fields = model.lines.map((l) => l.split(/\s+/)).map(([field, type]) => ({ field, relation: models.some((m) => m.name === type.replace(/[?[\]]/g, "")) }));
    expect(Object.keys(tables[name].fields).sort()).toEqual(fields.map((f) => f.field).sort());
    for (const { field, relation } of fields) expect(tables[name].fields[field].to === "relation", `${name}.${field}`).toBe(relation);
  });

  it("sends values only to columns that exist", () => {
    const named = ["owner export", "operator export", "dropped", "relation"];
    for (const [name, table] of Object.entries(tables as Record<string, any>)) {
      const goals = Object.entries(table.fields as Record<string, any>).flatMap(([field, r]) => [r.to].flat().map((to: string) => ({ field, to, how: r.how })));
      for (const { field, to, how } of goals) {
        if (!named.includes(to)) {
          const [t, c] = to.split(".");
          expect(target[t]?.columns, `${name}.${field} -> ${to}`).toHaveProperty(c);
        }
        if (to === "dropped") expect(how, `${name}.${field} is dropped without a reason`).toBeTruthy();
      }
      for (const to of Object.keys(table.fills ?? {})) expect(target[to.split(".")[0]].columns).toHaveProperty(to.split(".")[1]);
      const kinds = new Set(goals.map((g) => (named.includes(g.to) ? g.to : "column")));
      expect(table.end, name).toBe(kinds.has("column") ? "copied" : [...kinds].some((k) => k.endsWith("export")) ? "exported" : "dropped");
    }
  });

  it("fills every column of the new tables that 4.x feeds", () => {
    const fed = new Set(Object.values(tables as Record<string, any>).flatMap((t) => [...Object.values(t.fields as Record<string, any>).flatMap((r) => [r.to].flat()), ...Object.keys(t.fills ?? {})]));
    for (const t of ["User", "Account", "ApiToken", "Collection", "Item", "Version"]) {
      expect(Object.keys(target[t].columns).filter((c) => !fed.has(`${t}.${c}`)), t).toEqual([]);
    }
  });

  it("pins the migrations of the last 4.x release", () => {
    for (const name of OLD_SCHEMAS.names) {
      const folders = readdirSync(join(ROOT, OLD_SCHEMAS.folder, `migrations-${name}`), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
      expect([...rules.source.migrations[name]].sort(), name).toEqual(folders.sort());
    }
    expect(Object.keys(rules.source.migrations).sort()).toEqual([...OLD_SCHEMAS.names].sort());
  });

  it("exports every row with its own id and the key of its owner", () => {
    const { owner } = readJson("migration/tables.json").exports;
    for (const [name, table] of Object.entries(tables as Record<string, any>)) {
      const sent = (to: string) => Object.keys(table.fields).filter((f) => [table.fields[f].to].flat().includes(to));
      for (const to of ["owner export", "operator export"]) if (sent(to).length) expect(sent(to), `${name} to the ${to}`).toContain("id");
      if (!sent("owner export").length) continue;
      const [key, parent] = (owner[name] ?? owner["every other table"]).split(", then ");
      expect(sent("owner export"), `${name} by ${key}`).toContain(key);
      if (parent) expect(tables[parent.split(".")[0]].fields[parent.split(".")[1]].to).toContain("owner export");
    }
    expect(sentTwice()).toEqual([]);
    function sentTwice() {
      return Object.entries(tables as Record<string, any>).flatMap(([n, t]) => Object.entries(t.fields as Record<string, any>).filter(([, r]) => new Set([r.to].flat()).size !== [r.to].flat().length).map(([f]) => `${n}.${f}`));
    }
  });

  it("writes export rows that lose nothing", () => {
    const { examples } = readJson("migration/tables.json").exports;
    const shown = new Set<string>();
    for (const c of examples) {
      const model = models.find((m) => m.name === c.table)!;
      const json = model.lines.map((l) => l.split(/\s+/)).filter(([, type]) => type.replace("?", "") === "Json").map(([field]) => field);
      expect(json.length, c.table).toBeGreaterThan(0);
      expect(exportRow(c.table, c.to, c.source, json)).toEqual(c.row);
      shown.add(JSON.stringify(c.row.variables ?? "SQL NULL"));
    }
    expect(shown).toContain(JSON.stringify({ jsonText: "null" }));
    expect(shown).toContain(JSON.stringify("SQL NULL"));
    expect(new Set(examples.map((c: any) => JSON.stringify(c.row))).size).toBe(examples.length);
  });

  it("never exports a credential", () => {
    for (const [name, table] of Object.entries(tables as Record<string, any>)) {
      for (const [field, r] of Object.entries(table.fields as Record<string, any>)) {
        if (/token(?!sUsed)|secret|publicKey|sessionToken|ipHash/i.test(field) && r.to !== "relation") expect([r.to].flat().join(), `${name}.${field}`).not.toMatch(/export/);
      }
    }
  });
});

describe("every value of an old enum has one rule", () => {
  it("maps each of the 53 types once", () => {
    const [first, ...others] = values("TemplateType");
    expect(first).toHaveLength(53);
    for (const other of others) expect(other).toEqual(first);
    expect(Object.keys(types.types).sort()).toEqual([...first].sort());
  });

  it("maps to a kind, and gives every type a file name", () => {
    const kinds = Object.keys(readJson("kinds.json").kinds);
    for (const [name, t] of Object.entries(types.types as Record<string, any>)) {
      expect(kinds, name).toContain(t.kind);
      expect(Object.keys(types.public), name).toContain(t.public);
      expect(Boolean(t.file) || /^\.[a-z]+$/.test(t.ext ?? ""), name).toBe(true);
    }
  });

  it("names every enum and every value of it", () => {
    const { about: _about, ...listed } = readJson("migration/tables.json").enums;
    expect(Object.keys(listed).sort()).toEqual([...new Set(enums.map((e) => e.name))].sort());
    for (const [name, e] of Object.entries(listed as Record<string, any>)) {
      if (e.values) for (const real of values(name)) expect([...e.values].sort(), name).toEqual([...real].sort());
      else expect(e.rule, name).toMatch(/^(types|rules)\.json/);
    }
  });

  it("maps every token role and user role", () => {
    expect(Object.keys(rules.tokens.roles).sort()).toEqual([...values("ApiTokenRole")[0]].sort());
    expect(Object.keys(rules.roles).sort()).toEqual([...values("UserRole")[0]].sort());
    expect(values("BlueprintVisibility")[0].filter((v) => !rules.visibility.examples.some((e: any) => e.visibility === v))).toEqual([]);
  });
});

describe("the examples follow the rules", () => {
  it("derives ids", () => {
    for (const c of rules.ids.examples) expect(importId(testKey(c.testKey), c.what, c.source)).toBe(c.id);
  });

  it.each(rules.versions.examples.map((c: any) => [c.name, c]) as [string, any][])("versions: %s", (_name, c: any) => {
    const item = rules.ids.examples.find((e: any) => e.what === "version").source.split(":")[0];
    const got = repairVersions(c.pointer, c.text, c.stored, (n) => importId(testKey("one"), "version", `${item}:${n}`));
    const { nextSave, ...expected } = c.expect;
    expect(got).toEqual(expected);
    if (nextSave) expect((got as { current: number }).current + 1).toBe(nextSave);
  });

  it.each(types.fitExamples.map((c: any) => [`${c.type} ${c.oldPath}`, c]) as [string, any][])("files: %s", (_name, c: any) => {
    const got = importedFile(c.type, c.text, c.oldPath, types.fitExamplesItemId);
    expect(got).toEqual({ kind: c.kind, file: c.file, fits: c.fits, folder: c.folder });
    // What did not fit has no place, apart from a Codex agent file that is already in it.
    if (!c.fits && !c.oldPath?.startsWith(".codex/agents/")) {
      const places = [got.file, ...(got.folder ? [`${got.folder}/${got.file}`] : [])];
      for (const place of places) expect(mayInstall("project", got.kind, place), place).toBe(false);
    }
  });

  it("visibility and dates", () => {
    for (const c of rules.visibility.examples) expect(staysPublic(c, c.fits, true), JSON.stringify(c)).toBe(c.public);
    for (const c of rules.visibility.fileName.examples) {
      expect(publicRepositoryPath(c.oldPath), c.oldPath).toBe(c.publicPath);
      expect(nameWasPublic(c.type, c.publicPath, c.file, rules.visibility.fileName.itemId), JSON.stringify(c)).toBe(c.wasPublic);
      expect(staysPublic({ visibility: "PUBLIC", isPublic: true, teamId: null, type: c.type }, true, c.wasPublic)).toBe(c.wasPublic);
    }
    for (const c of rules.versions.dateExamples) expect(addedVersionDate(c.itemUpdatedAt, c.storedAt), JSON.stringify(c)).toBe(c.addedAt);
  });

  it.each(rules.source.examples.map((c: any) => [c.name, c]) as [string, any][])("source: %s", (_name, c: any) => {
    const store = (name: string) => ({
      migrations: rules.source.migrations[name].map((m: string) => ({ name: m, finished: true })),
      tables: ["_prisma_migrations", ...Object.keys(tables).filter((t) => tables[t].schema === name)],
    });
    const stores: Record<string, any> = Object.fromEntries(OLD_SCHEMAS.names.map((n) => [n, store(n)]));
    for (const [name, change] of Object.entries((c.change ?? {}) as Record<string, any>).filter(([n]) => n !== "target")) {
      if (change === null || typeof change === "string") stores[name] = change;
      else if (change.migrationsOf) stores[name] = store(change.migrationsOf);
      else if (change.without) stores[name].migrations = stores[name].migrations.filter((m: any) => m.name !== change.without);
      else if (change.plus) stores[name].migrations.push({ name: change.plus, finished: true });
      else if (change.unfinished) stores[name].migrations.find((m: any) => m.name === change.unfinished).finished = false;
      else if (change.extraTable) stores[name].tables.push(change.extraTable);
    }
    expect(checkSource(stores, { rows: 0, sameAs: null, locked: false, ...c.change?.target })).toBe(c.expect);
  });

  it("dates that have no form", () => {
    for (const c of rules.source.dates.examples) expect(dateFits(c.value) ? "go" : "stop", c.value).toBe(c.expect);
  });

  it("tokens that wait in a login", () => {
    for (const c of rules.tokens.handoffs.examples) expect(handoffs(c.logins, c.tokens), c.name).toEqual(c.expect);
  });

  it("sign-in", () => {
    for (const c of rules.signIn.examples) expect(signInResult(c.account, c.source, c.target), c.name).toBe(c.result);
    for (const c of rules.signIn.addresses.cases) expect(newAddresses(c.old), JSON.stringify(c)).toEqual(c.new);
    for (const c of rules.signIn.accepting) expect(mayGoOn(c.lost, c.accepted) ? "go" : "stop", JSON.stringify(c)).toBe(c.expect);
  });

  it("explains every reason to stop", () => {
    const shown = [...rules.source.examples.map((c: any) => c.expect), ...rules.tokens.handoffs.examples.map((c: any) => c.expect.stop), ...rules.versions.examples.map((c: any) => c.expect.stop)];
    expect(shown.filter((s) => s && s !== "go" && !rules.stops[s])).toEqual([]);
  });

  it("the worked import gives exactly the expected rows", () => {
    const { source, expected, testKey: keyName, cutoverAt } = readJson("migration/example.json");
    const id = (what: string, from: string) => importId(testKey(keyName), what, from);
    const got: Record<string, any[]> = { User: [], Collection: [], Item: [], Version: [], ApiToken: [] };
    const publicOwners = new Set<string>();
    const places: string[] = [];
    const report: Record<string, number> = Object.fromEntries(Object.keys(expected.report).map((k) => [k, 0]));
    const count = (key: string, yes: boolean) => { if (yes) report[key]++; };

    for (const t of source.UserTemplate) {
      expect(source.User.map((u: any) => u.id), t.id).toContain(t.userId);
      if (t.teamId) expect(source.Team.map((x: any) => x.id), t.id).toContain(t.teamId);
      const file = importedFile(t.type, t.content, t.repositoryPath, t.id);
      const wasPublic = nameWasPublic(t.type, publicRepositoryPath(t.repositoryPath), file.file, t.id);
      const isPublic = staysPublic(t, file.fits, wasPublic);
      count("kind_not_kept", !file.fits);
      count("public_path_changed", !isPublic && staysPublic(t, file.fits, true));
      if (isPublic) publicOwners.add(t.userId);
      const home = source.Hierarchy.find((h: any) => h.id === t.hierarchyId && h.userId === t.userId);
      const rows = source.UserTemplateVersion.filter((v: any) => v.templateId === t.id);
      const repaired = repairVersions(t.currentVersion, t.content, rows.map((v: any) => ({ id: v.id, version: v.version, text: v.content })), (n) => id("version", `${t.id}:${n}`));
      if ("stop" in repaired) throw new Error("the example must not stop");
      count("pointer_differs", repaired.pointerDiffers);
      count("version_added", repaired.versions.length > rows.length);
      const collectionId = isPublic ? id("public", t.userId) : (home?.id ?? id("personal", t.userId));
      const place = knownPlace(file, t.content);
      count("place_not_allowed", file.kind !== "skill" && place !== null && !mayInstall("project", file.kind, place));
      if (place !== null) places.push(JSON.stringify([collectionId, pathKey(place)]));
      got.Item.push({ id: t.id, collectionId, kind: file.kind, file: file.file, repositoryPath: file.folder, currentVersion: repaired.current });
      for (const [vid, number, text] of repaired.versions) {
        const old = rows.find((v: any) => v.id === vid);
        got.Version.push({ id: vid, itemId: t.id, number, text, note: old?.changelog ?? null, createdAt: old?.createdAt ?? addedVersionDate(t.updatedAt, rows.map((v: any) => v.createdAt)) });
      }
    }
    report.place_shared = places.filter((p) => places.filter((q) => q === p).length > 1).length;
    for (const u of source.User) {
      got.User.push({ id: u.id, role: rules.roles[u.role], canPublish: publicOwners.has(u.id) });
      got.Collection.push({ id: id("personal", u.id), userId: u.id, name: rules.collections.names.personal, visibility: "private", isPersonal: true, repositoryRoot: null, createdAt: u.createdAt });
    }
    for (const h of source.Hierarchy) {
      count("root_as_name", h.name === h.repositoryRoot);
      got.Collection.push({ id: h.id, userId: h.userId, name: h.name, visibility: "private", isPersonal: false, repositoryRoot: h.repositoryRoot, createdAt: h.createdAt });
    }
    for (const u of publicOwners) got.Collection.push({ id: id("public", u), userId: u, name: rules.collections.names.public, visibility: "public", isPersonal: false, repositoryRoot: null, createdAt: cutoverAt });
    const waiting = handoffs(source.CliSession, source.ApiToken);
    if ("stop" in waiting) throw new Error("the example must not stop");
    report.handoff_unresolved = waiting.revoked!.length;
    report.handoff_token_missing = waiting.missing!;
    for (const t of source.ApiToken) {
      const role = rules.tokens.roles[t.role];
      got.ApiToken.push({ id: t.id, role: role.role, scope: "all", revokedAt: t.revokedAt ?? (role.revoked || waiting.revoked!.includes(t.id) ? cutoverAt : null) });
    }

    const byId = (list: any[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const table of Object.keys(got)) expect(byId(got[table]), table).toEqual(byId(expected[table]));
    expect(report).toEqual(expected.report);
    expect(Object.keys(report).filter((k) => !rules.report[k])).toEqual([]);
    expect([...Object.keys(got), "report"].sort()).toEqual(Object.keys(expected).sort());
  });
});

describe("only made-up data", () => {
  it("uses example addresses and marked ids", () => {
    const text = JSON.stringify([rules, types, readJson("migration/example.json"), readJson("tracking.json")]);
    for (const [address] of text.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) expect(address).toMatch(/@example\.com$/);
    for (const [host] of text.matchAll(/https?:\/\/[^"/]+/g)) expect(host).toMatch(/\.example$/);
  });
});

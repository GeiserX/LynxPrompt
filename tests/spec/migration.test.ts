// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importedFile, importId, readJson, repairVersions, ROOT, staysPublic } from "./reference";

// The schemas of 4.x. When they leave prisma/, change this one constant.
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
    expect(got).toEqual(c.expect);
  });

  it("files, visibility and dates", () => {
    for (const c of types.fitExamples) {
      const { kind, file, fits, folder } = importedFile(c.type, c.text, c.oldPath, c.itemId ?? "id");
      expect({ kind, file, fits, folder }, `${c.type} ${c.oldPath}`).toEqual({ kind: c.kind, file: c.file, fits: c.fits, folder: c.folder });
    }
    for (const c of rules.visibility.examples) expect(staysPublic(c, c.fits), JSON.stringify(c)).toBe(c.public);
    for (const c of rules.versions.dateExamples) expect([c.itemUpdatedAt, c.newestStoredAt ?? ""].sort().at(-1)).toBe(c.addedAt);
  });

  it("sign-in", () => {
    for (const c of rules.signIn.examples) {
      const before = c.email || c.providers.length > 0;
      const after = (c.email && c.instance.mail) || c.providers.some((p: string) => c.instance.providers.includes(p));
      expect(after ? "ok" : before ? "stop" : "count", JSON.stringify(c)).toBe(c.result);
    }
  });

  it("the worked import gives exactly the expected rows", () => {
    const { source, expected, testKey: keyName, cutoverAt } = readJson("migration/example.json");
    const id = (what: string, from: string) => importId(testKey(keyName), what, from);
    const got: Record<string, any[]> = { User: [], Collection: [], Item: [], Version: [], ApiToken: [] };
    const publicOwners = new Set<string>();

    for (const t of source.UserTemplate) {
      const file = importedFile(t.type, t.content, t.repositoryPath, t.id);
      const isPublic = staysPublic(t, file.fits);
      if (isPublic) publicOwners.add(t.userId);
      const home = source.Hierarchy.find((h: any) => h.id === t.hierarchyId && h.userId === t.userId);
      const rows = source.UserTemplateVersion.filter((v: any) => v.templateId === t.id);
      const repaired = repairVersions(t.currentVersion, t.content, rows.map((v: any) => ({ id: v.id, version: v.version, text: v.content })), (n) => id("version", `${t.id}:${n}`));
      if ("stop" in repaired) throw new Error("the example must not stop");
      got.Item.push({ id: t.id, collectionId: isPublic ? id("public", t.userId) : (home?.id ?? id("personal", t.userId)), kind: file.kind, file: file.file, repositoryPath: file.folder, currentVersion: repaired.current });
      for (const [vid, number, text] of repaired.versions) {
        const old = rows.find((v: any) => v.id === vid);
        const added = [t.updatedAt, ...rows.map((v: any) => v.createdAt)].sort().at(-1);
        got.Version.push({ id: vid, itemId: t.id, number, text, note: old?.changelog ?? null, createdAt: old?.createdAt ?? added });
      }
    }
    for (const u of source.User) {
      got.User.push({ id: u.id, role: rules.roles[u.role], canPublish: publicOwners.has(u.id) });
      got.Collection.push({ id: id("personal", u.id), userId: u.id, name: rules.collections.names.personal, visibility: "private", isPersonal: true, repositoryRoot: null });
    }
    for (const h of source.Hierarchy) got.Collection.push({ id: h.id, userId: h.userId, name: h.name, visibility: "private", isPersonal: false, repositoryRoot: h.repositoryRoot });
    for (const u of publicOwners) got.Collection.push({ id: id("public", u), userId: u, name: rules.collections.names.public, visibility: "public", isPersonal: false, repositoryRoot: null });
    const waiting = new Set(source.CliSession.filter((s: any) => s.token !== null).map((s: any) => s.apiTokenId));
    for (const t of source.ApiToken) {
      const role = rules.tokens.roles[t.role];
      got.ApiToken.push({ id: t.id, role: role.role, scope: "all", revokedAt: t.revokedAt ?? (role.revoked || waiting.has(t.id) ? cutoverAt : null) });
    }

    const byId = (list: any[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const table of Object.keys(expected)) expect(byId(got[table]), table).toEqual(byId(expected[table]));
    expect(Object.keys(got).sort()).toEqual(Object.keys(expected).sort());
  });
});

describe("only made-up data", () => {
  it("uses example addresses and marked ids", () => {
    const text = JSON.stringify([rules, types, readJson("migration/example.json"), readJson("tracking.json")]);
    for (const [address] of text.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) expect(address).toMatch(/@example\.com$/);
    for (const [host] of text.matchAll(/https?:\/\/[^"/]+/g)) expect(host).toMatch(/\.example$/);
  });
});

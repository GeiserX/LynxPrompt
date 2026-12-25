// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { readJson, readText, ROOT } from "./reference";

const api = YAML.parse(readText("openapi.yaml"));
const { errors, onEveryOperation } = readJson("errors.json");
const access = readJson("access.json");
const { limits } = readJson("limits.json");
const v1 = readJson("v1.json");
const operations = Object.entries(api.paths as Record<string, any>).flatMap(([path, methods]) =>
  Object.entries(methods as Record<string, any>).map(([method, op]) => ({ path, method, ...op }))
);
const each = operations.map((op) => [op.operationId as string, op] as const);

function walk(node: any, visit: (n: any) => void) {
  if (node === null || typeof node !== "object") return;
  visit(node);
  for (const child of Object.values(node)) walk(child, visit);
}

describe("access.json", () => {
  const actors = Object.keys(access.actors);
  const cells = Object.entries(access.actions as Record<string, any>).flatMap(([action, a]) =>
    ["any", "private", "public"].filter((c) => a[c]).map((context) => ({ action, context, cell: a[context] as Record<string, string> }))
  );
  const allowed = (action: string, actor: string) => cells.some((c) => c.action === action && c.cell[actor] === "allow");

  it("answers allow or deny for every actor and action", () => {
    for (const { action, context, cell } of cells) {
      expect(Object.keys(cell), `${action} ${context}`).toEqual(actors);
      for (const value of Object.values(cell)) expect(["allow", "deny"]).toContain(value);
    }
    for (const [action, a] of Object.entries(access.actions as Record<string, any>)) {
      expect(Object.keys(a).filter((k) => ["any", "private", "public"].includes(k)).join(), action).toMatch(/^(any|private,public)$/);
    }
  });

  it("keeps history for the owner's browser session", () => {
    const history = cells.filter((c) => c.action.startsWith("history.") || c.action === "item.restore");
    expect(history.length).toBeGreaterThan(8);
    for (const { cell } of history) expect(actors.filter((a) => cell[a] === "allow")).toEqual(["owner"]);
  });

  it("keeps private things private and tokens narrow", () => {
    const others = ["stranger", "admin", "write_token_outside", "read_token_outside", "read_link_outside", "anonymous"];
    for (const c of cells.filter((x) => x.context === "private")) expect(others.filter((a) => c.cell[a] === "allow"), c.action).toEqual([]);
    const tokens = ["write_token", "write_token_outside", "read_token", "read_token_outside", "read_link", "read_link_outside"];
    const reading = /\.(read|read_root|read_placement|list|download|search|start|collect|revoke_self)$/;
    for (const c of cells.filter((x) => !reading.test(x.action))) {
      const may = tokens.filter((a) => c.cell[a] === "allow");
      expect(may, `${c.action} ${c.context}`).toEqual(["item.create", "item.save", "item.update"].includes(c.action) && c.context === "private" ? ["write_token"] : []);
    }
  });

  it("lets everyone do what the public may do", () => {
    for (const c of cells.filter((x) => x.cell.anonymous === "allow")) expect(Object.values(c.cell).every((v) => v === "allow"), c.action).toBe(true);
  });

  it("is used by the operations, action by action", () => {
    expect([...new Set(operations.flatMap((op) => op["x-access"]))].sort()).toEqual(Object.keys(access.actions).sort());
  });

  it.each(each)("%s takes the credentials that access.json allows", (_id, op) => {
    const actions = op["x-access"].filter((a: string) => !access.actions[a].onDeny);
    const may = (...who: string[]) => actions.some((a: string) => who.some((w) => allowed(a, w)));
    const want = [
      ...(may("owner", "stranger", "admin") ? ["session"] : []), ...(may("write_token", "read_token", "write_token_outside", "read_token_outside") ? ["token"] : []),
      ...(may("read_link", "read_link_outside") ? ["readLink"] : []), ...(may("anonymous") ? [""] : []),
    ];
    expect(op.security.map((s: object) => Object.keys(s).join())).toEqual(want);
  });
});

describe("openapi.yaml", () => {
  it("has working references and unique operation ids", () => {
    walk(api, (n) => {
      if (typeof n.$ref !== "string") return;
      const found = n.$ref.replace("#/", "").split("/").reduce((at: any, key: string) => at?.[key], api);
      expect(found, n.$ref).toBeDefined();
    });
    expect(new Set(operations.map((op) => op.operationId)).size).toBe(operations.length);
  });

  it("takes its numbers from limits.json", () => {
    let seen = 0;
    walk(api, (n) => {
      if (!n["x-limit"]) return;
      seen++;
      const key = ["maxLength", "maximum", "maxItems"].find((k) => k in n) ?? "default";
      expect(n[key], n["x-limit"]).toBe(limits[n["x-limit"]]?.value);
    });
    expect(seen).toBeGreaterThan(20);
    walk(api, (n) => {
      for (const key of ["maxLength", "maximum", "maxItems"]) if (typeof n[key] === "number") expect(n["x-limit"], `${key} ${n[key]} has no x-limit`).toBeTruthy();
    });
    const days = operations.find((op) => op.operationId === "createToken")!.requestBody.content["application/json"].schema.properties.expiresInDays;
    expect(days.default).toBe(limits.tokenDaysDefault.value);
    const code = operations.find((op) => op.operationId === "startCliLogin")!.responses["201"].content["application/json"].schema.properties.code;
    expect(code.pattern).toContain(`{${limits.cliCodeCharacters.value}}`);
  });

  it("knows exactly the codes of errors.json", () => {
    expect(api.components.schemas.Error.properties.error.enum).toEqual(Object.keys(errors));
    const used = new Set([...onEveryOperation, ...operations.flatMap((op) => op["x-errors"])]);
    expect(Object.keys(errors).filter((e) => !used.has(e))).toEqual([]);
    expect([...used].filter((e) => !errors[e as string])).toEqual([]);
  });

  it("says what every detail holds", () => {
    const { detailShapes } = readJson("errors.json");
    const named = Object.values(errors as Record<string, any>).flatMap((e) => e.details ?? []);
    expect([...new Set([...named, "path"])].sort()).toEqual(Object.keys(detailShapes).filter((k) => k !== "about").sort());
    const shown = readJson("archive.json").cases.flatMap((c: any) => Object.keys(c.expect.details ?? {}));
    expect(shown.filter((k: string) => !detailShapes[k])).toEqual([]);
  });

  it.each(each)("%s has an answer for every error it names", (_id, op) => {
    const want = [...new Set(op["x-errors"].map((e: string) => String(errors[e].status)))].sort();
    const got = Object.keys(op.responses).filter((s) => /^[45]/.test(s)).sort();
    expect(got).toEqual(want);
    expect(Object.keys(op.responses).some((s) => s.startsWith("2"))).toBe(true);
    expect(op.responses.default.$ref).toBe("#/components/responses/Common");
    for (const e of op["x-errors"]) expect(op.responses[String(errors[e].status)].description).toContain(`\`${e}\``);
    // `Error` also fits every special body, so `oneOf` would refuse valid answers.
    for (const status of got) expect(op.responses[status].content["application/json"].schema, status).not.toHaveProperty("oneOf");
    expect([...op.path.matchAll(/\{(\w+)\}/g)].map((m: any) => m[1])).toEqual((op.parameters ?? []).filter((p: any) => p.in === "path").map((p: any) => p.name));
  });

  it.each(each)("%s follows the rules for writes and denials", (_id, op) => {
    const has = (e: string) => op["x-errors"].includes(e);
    const session = op.security.some((s: any) => s.session);
    const anonymous = op.security.some((s: any) => Object.keys(s).length === 0);
    if (op.method !== "get" && session) expect(has("origin_refused")).toBe(true);
    if (!anonymous) expect(has("sign_in_required")).toBe(true);
    if (/\{/.test(op.path)) expect(has("not_found")).toBe(true);
    const changesItem = ["item.save", "item.restore", "item.delete", "history.delete", "item.move_out"].some((a) => op["x-access"].includes(a));
    expect(JSON.stringify([op.parameters, op.requestBody]).includes("baseVersion")).toBe(changesItem);
    expect(has("version_conflict")).toBe(changesItem);
    const changesDetails = ["item.update", "collection.update", "collection.delete", "collection.publish", "collection.unpublish"].some((a) => op["x-access"].includes(a));
    expect(JSON.stringify([op.parameters, op.requestBody]).includes("baseUpdatedAt")).toBe(changesDetails);
    expect(has("changed_since_read")).toBe(changesDetails);
  });

  it("keeps digests, notes and places out of lists", () => {
    for (const name of ["ItemSummary", "PublicItem", "Collection", "VersionSummary", "AdminUser"]) {
      expect(JSON.stringify(api.components.schemas[name]), name).not.toMatch(/sha256|Manifest|"note"|repositoryPath|repositoryRoot/);
    }
  });

  it("documents the details of the conflict answers", () => {
    for (const name of ["VersionConflict", "ChangedSinceRead", "ReviewRequired", "ReviewOutdated"]) {
      const { error, details } = api.components.schemas[name].properties;
      expect([...details.required].sort(), name).toEqual([...errors[error.const].details].sort());
    }
  });
});

describe("codes in the data files", () => {
  it("uses only known errors in the zip cases", () => {
    for (const c of readJson("archive.json").cases) if (c.expect.error) expect(errors, c.name).toHaveProperty(c.expect.error);
    for (const c of readJson("archive.json").cases) if (c.expect.details?.limit) expect(c.expect.details.max, c.name).toBe(limits[c.expect.details.limit].value);
  });
});

describe("v1.json", () => {
  it("gives old clients the same sentence in both fields", () => {
    expect(v1.gone.status).toBe(410);
    expect(v1.gone.body.error).toBe(v1.gone.body.message);
    expect(v1.gone.headers["Cache-Control"]).toBe("no-store");
  });

  it("covers every client route of 4.x that is still in the code", () => {
    const routes: string[] = [];
    const find = (folder: string) => {
      const at = join(ROOT, "src/app", folder);
      if (!existsSync(at)) return;
      for (const e of readdirSync(at, { withFileTypes: true })) {
        if (e.isDirectory()) find(`${folder}/${e.name}`);
        else if (e.name === "route.ts") routes.push(folder);
      }
    };
    for (const folder of ["/api/v1", "/api/cli-auth", "/api/blueprints", "/api/user/wizard-preferences"]) find(folder);
    const gone = (path: string) => v1.gone.paths.some((p: string) => (p.endsWith("/*") ? path.startsWith(p.slice(0, -1)) : path === p));
    const kept = v1.kept.map((k: any) => k.path);
    expect(routes.filter((r) => gone(r) === kept.includes(r))).toEqual([]);
  });
});

describe("the pages", () => {
  const pages = readdirSync(join(ROOT, "spec")).filter((f) => f.endsWith(".md"));
  const all = pages.map((p) => readText(p)).join("\n");

  it("link only to files that exist", () => {
    for (const page of pages) {
      for (const [, to] of readText(page).matchAll(/\]\(([^)#:]+)(?:#[^)]*)?\)/g)) expect(existsSync(join(ROOT, "spec", to)), `${page} -> ${to}`).toBe(true);
    }
  });

  it("name only limits and codes that exist", () => {
    for (const [, key] of all.matchAll(/`limits\.(\w+)`/g)) if (key !== "json") expect(limits, key).toHaveProperty(key);
    for (const [, code] of all.matchAll(/\b[45]\d\d `([a-z_]+)`/g)) expect(errors, code).toHaveProperty(code);
    for (const [, status, code] of all.matchAll(/\b([45]\d\d) `([a-z_]+)`/g)) expect(errors[code].status, code).toBe(Number(status));
  });

  it("show JSON that parses", () => {
    for (const [, block] of all.matchAll(/```json\n([\s\S]*?)```/g)) expect(() => JSON.parse(block)).not.toThrow();
  });

  it("have a README row for every file of the folder", () => {
    const readme = readFileSync(join(ROOT, "spec/README.md"), "utf8");
    for (const f of readdirSync(join(ROOT, "spec")).filter((x) => x !== "README.md" && x !== "migration")) expect(readme, f).toContain(f);
  });
});

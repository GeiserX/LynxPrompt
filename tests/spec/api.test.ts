// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import {
  checkField, cliCodeHash, decide, findFacts, limit, newToken, oldPage, readJson, readText, reviewAnswer, rewrapEnd, ROOT, runChanges, store,
} from "./reference";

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

  it("hides a stopped collection from readers and opens nothing to writers", () => {
    for (const c of access.suspended.cases) expect(decide(c.action, c.actor, "public", false), `${c.action} ${c.actor}`).toBe(c.answer);
    for (const action of [...access.readsPublic, ...access.makesPublic]) expect(access.actions).toHaveProperty([action]);
    for (const { action } of cells.filter((c) => c.context === "public")) {
      const now = access.actions[action];
      for (const actor of actors) {
        const stopped = decide(action, actor, "public", false);
        // Nobody gains anything while publishing is stopped.
        if (stopped === "allow") expect(now.public[actor], `${action} ${actor}`).toBe("allow");
        if (access.makesPublic.includes(action)) expect(stopped, `${action} ${actor}`).not.toBe("allow");
      }
    }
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
      const key = ["maxLength", "maximum", "maxItems", "x-maxUtf8Bytes"].find((k) => k in n) ?? "default";
      expect(n[key], n["x-limit"]).toBe(limits[n["x-limit"]]?.value);
    });
    expect(seen).toBeGreaterThan(20);
    walk(api, (n) => {
      for (const key of ["maxLength", "maximum", "maxItems", "x-maxUtf8Bytes"]) if (typeof n[key] === "number") expect(n["x-limit"], `${key} ${n[key]} has no x-limit`).toBeTruthy();
    });
    walk(api, (n) => {
      if (n["x-limit"]?.endsWith("Bytes")) expect(n, JSON.stringify(n)).not.toHaveProperty("maxLength");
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
    expect(errors.not_found.body.error).toBe("not_found");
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
    expect(op["x-errors"].filter((e: string) => onEveryOperation.includes(e))).toEqual([]);
    const session = op.security.some((s: any) => s.session);
    const anonymous = op.security.some((s: any) => Object.keys(s).length === 0);
    if (op.method !== "get" && session) expect(has("origin_refused")).toBe(true);
    if (!anonymous) expect(has("sign_in_required")).toBe(true);
    expect((op.parameters ?? []).some((p: any) => p.$ref === "#/components/parameters/ForAccount")).toBe(session);
    const changesItem = ["item.save", "item.restore", "item.delete", "history.delete", "item.move_out"].some((a) => op["x-access"].includes(a));
    expect(JSON.stringify([op.parameters, op.requestBody]).includes("baseVersion")).toBe(changesItem);
    expect(has("version_conflict")).toBe(changesItem);
    const changesDetails = ["item.update", "collection.update", "collection.delete", "collection.publish", "collection.unpublish"].some((a) => op["x-access"].includes(a));
    expect(JSON.stringify([op.parameters, op.requestBody]).includes("baseUpdatedAt")).toBe(changesDetails);
    // Everything that changes or removes an item, or takes it away, names the collection too.
    const namesPlace = ["item.save", "item.restore", "item.delete", "item.move_out"].some((a) => op["x-access"].includes(a));
    const places = JSON.stringify([op.parameters, op.requestBody]).match(/baseCollectionId/g)?.length ?? 0;
    expect(places > 0).toBe(namesPlace);
    expect(has("changed_since_read")).toBe(changesDetails || namesPlace);
    const needsPublishing = op["x-access"].some((a: string) => access.makesPublic.includes(a));
    expect(has("publishing_off")).toBe(needsPublishing);
  });

  it("needs every base that it takes", () => {
    let seen = 0;
    walk(api.paths, (n) => {
      for (const key of ["baseVersion", "baseCollectionId", "baseUpdatedAt"]) {
        if (n.properties?.[key]) { seen++; expect(n.required, key).toContain(key); }
        if (n.name === key) { seen++; expect(n.required, key).toBe(true); }
      }
    });
    expect(seen).toBeGreaterThan(12);
  });

  it("says whose thing it is, where a client needs to know", () => {
    const { schemas } = api.components;
    for (const name of ["Item", "ItemSummary", "CollectionDetail"]) expect(schemas[name].required, name).toContain("mine");
    expect(schemas.PublicItem.properties).not.toHaveProperty("mine");
  });

  it("shows no digest in a review or an error", () => {
    const { schemas } = api.components;
    for (const name of ["Review", "ReviewFile", "ReviewRequired", "Finding"]) expect(JSON.stringify(schemas[name]), name).not.toMatch(/sha256|schemas\/(File|Manifest)"/);
    const { sha256: _digest, ...rest } = schemas.File.properties;
    expect(schemas.ReviewFile.properties).toEqual(rest);
  });

  it("exports every column of an account and of a version", () => {
    const { tables } = readJson("database.json");
    const { ExportAccount, ExportItem, ItemSummary, CliLogin } = api.components.schemas;
    expect(Object.keys(ExportAccount.properties).sort()).toEqual(Object.keys(tables.User.columns).sort());
    expect(ExportAccount.required).toEqual(Object.keys(ExportAccount.properties));
    expect(Object.keys(ExportItem.properties).sort()).toEqual([...Object.keys(ItemSummary.properties).filter((k) => k !== "mine"), "repositoryPath", "versions"].sort());
    const version = Object.keys(ExportItem.properties.versions.items.properties);
    expect([...version, "itemId", "size", "fileCount", "archive"].sort()).toEqual(Object.keys(tables.Version.columns).sort());
    // More files than a classic zip can count.
    expect((limits.storedBytesPerUser.value / limits.countedBytesPerVersion.value) * limits.filesPerVersion.value).toBeGreaterThan(65535);
    expect(readText("api-v2.md")).toMatch(/ZIP64/);
    expect(CliLogin.properties.status.enum).toEqual(["pending", "approved"]);
  });

  it("closes downloads for a browser", () => {
    const zips = operations.filter((op) => op.responses["200"]?.content?.["application/zip"]);
    expect(zips.map((op) => op.operationId).sort()).toEqual(["downloadItem", "downloadVersion", "exportMe"]);
    for (const op of zips) expect(Object.keys(op.responses["200"].headers)).toEqual(expect.arrayContaining(["Content-Disposition", "Content-Security-Policy"]));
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

describe("changes.json", () => {
  const spec = readJson("changes.json");
  const known = (answer: string) => answer === "ok" || Boolean(errors[answer]);

  it.each(spec.bases.cases.map((c: any) => [c.name, c]) as [string, any][])("bases: %s", (_name, c: any) => {
    const got = runChanges(c.steps);
    expect(got.answers).toEqual(c.answers);
    for (const [item, collection] of Object.entries(c.end)) expect(got.rows[item].collection).toBe(collection);
    expect(c.answers.every(known)).toBe(true);
  });

  it("review", () => {
    for (const c of spec.review.cases) expect(reviewAnswer(c), JSON.stringify(c)).toBe(c.answer);
    expect(spec.review.cases.every((c: any) => known(c.answer))).toBe(true);
  });

  it.each(spec.storage.cases.map((c: any) => [c.name, c]) as [string, any][])("storage: %s", (_name, c: any) => {
    const got = store(c);
    expect(got.answers.map((a) => a.answer)).toEqual(c.answers);
    expect(got.instance).toBe(c.instanceAfter);
    if (c.actual) expect(got.answers[0].actual).toBe(c.actual);
    expect(got.instance).toBeLessThanOrEqual(limit("storedBytesPerInstance"));
  });

  it("fields", () => {
    for (const c of spec.fields.cases) {
      const text = c.text === null ? null : c.text.repeat(c.times ?? 1);
      expect(checkField(c.field, text, c.kind), JSON.stringify(c)).toEqual(c.answer ? { answer: c.answer } : { stored: c.stored ?? text });
    }
  });

  it("tokens", () => {
    for (const c of spec.tokens.cases) expect(newToken(c), JSON.stringify(c)).toBe(c.answer);
    expect(spec.tokens.cases.every((c: any) => known(c.answer))).toBe(true);
  });

  it("the test value moves to the new key last", () => {
    for (const { found, ...end } of readJson("sealing.json").rewrap.cases) expect(rewrapEnd(found, "one", "two")).toEqual(end);
  });

  it("cliLogin: every state by every event", () => {
    const { states } = spec.cliLogin;
    const events = Object.keys(states.pending);
    const reasons = [...readJson("errors.json").detailShapes.reason.matchAll(/`(\w+)`/g)].map((m: any) => m[1]);
    const seen = new Set<string>();
    for (const [state, row] of Object.entries(states as Record<string, any>)) {
      expect(Object.keys(row).sort(), state).toEqual([...events].sort());
      for (const [event, { answer, next, revokes }] of Object.entries(row as Record<string, any>)) {
        expect(states, `${state} ${event}`).toHaveProperty(next);
        const [status, word] = (answer ?? "").split(" ");
        if (status === "410") { expect(reasons, `${state} ${event}`).toContain(word); seen.add(word); }
        if (status === "422") expect(errors).toHaveProperty(word);
        // A token leaves its login once: it is handed out, or it is revoked.
        if (state === "approved" && next !== "approved") expect(revokes === true, event).toBe(event !== "collect");
        else expect(revokes, `${state} ${event}`).toBeUndefined();
        if (event === "collect") expect(status === "200").toBe(state === "approved");
        if (event === "wrong_verifier") expect(answer, state).toBe("404");
        if (event === "approve") expect(status === "204").toBe(state === "pending");
        if (!["pending", "approved"].includes(state)) expect([state, "gone"]).toContain(next);
      }
    }
    expect([...seen].sort()).toEqual([...reasons].sort());
    const stored = readJson("database.json").tables.CliSession.columns.status.type.split(" | ");
    expect(stored.filter((s: string) => !states[s])).toEqual([]);
  });

  it("the code of a login has a keyed hash", () => {
    const { cliCode, testKeys } = readJson("sealing.json");
    for (const typed of cliCode.typed) expect(cliCodeHash(Buffer.from(testKeys[cliCode.key].hex, "hex"), cliCode.loginId, typed)).toBe(cliCode.codeHash);
  });
});

describe("findings.json", () => {
  const spec = readJson("findings.json");
  const bytesOf = (f: any) => (f.hex ? Buffer.from(f.hex, "hex") : Buffer.from(f.repeat ? f.repeat.before + f.repeat.text.repeat(f.repeat.times) : f.text));

  it("finds exactly what each case says", () => {
    for (const c of spec.cases) {
      const files = c.files.map((f: any) => ({ path: f.path, data: bytesOf(f), executable: f.executable ?? false }));
      expect(findFacts(c.kind, files), JSON.stringify(c.files)).toEqual(c.findings);
    }
  });

  it("finds the password in the address that the README of the CLI shows", () => {
    const [, address] = /a password in an address such as `([^`]+)`/.exec(readFileSync(join(ROOT, "cli/README.md"), "utf8"))!;
    expect(spec.secretPatterns.some((p: string) => new RegExp(p).test(address))).toBe(true);
  });

  it("looks for secrets in a time that grows with the text and not faster", () => {
    const starts = ["-----BEGIN ", "-----BEGIN A", "ghp_", "AKIA", "sk-", "xoxb-", "lp_", "glpat-", "npm_", "AIza", "sk_live_", "AWS_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY=", "SecretAccessKey ", "://", "://a", "://a:", "://a:b", ":", "a", "A", "1", "/", " ", "@", "a1", "a:"];
    const patterns = spec.secretPatterns.map((p: string) => new RegExp(p));
    const size = 500_000;
    const slow = starts.flatMap((start) => ["", "://a:", "://", "AWS_SECRET_ACCESS_KEY ", "glpat-"].flatMap((before) => {
      const text = before + start.repeat(size / start.length);
      const from = performance.now();
      patterns.forEach((p: RegExp) => p.test(text));
      return performance.now() - from > 1000 ? [before + start] : [];
    }));
    expect(slow).toEqual([]);
  }, 60_000);

  it("explains every fact of the API and shows each one", () => {
    const facts = api.components.schemas.Finding.properties.fact.enum;
    expect(Object.keys(spec.facts)).toEqual(facts);
    const shown = new Set(spec.cases.flatMap((c: any) => c.findings.map((f: any) => f.fact)));
    expect(facts.filter((f: string) => !shown.has(f))).toEqual([]);
  });
});

describe("codes in the data files", () => {
  it("uses only known errors in the zip cases", () => {
    for (const c of readJson("archive.json").cases) if (c.expect.error) expect(errors, c.name).toHaveProperty(c.expect.error);
    for (const c of readJson("archive.json").cases) if (c.expect.details?.limit) expect(c.expect.details.max, c.name).toBe(limits[c.expect.details.limit].value);
  });
});

describe("v1.json", () => {
  it("leads old page addresses to the item, or to the common 404", () => {
    for (const c of v1.pages.cases) expect(oldPage(c.path, ["tpl0000000000000000000001"], c.mayRead), c.path).toBe(c.redirect);
  });

  it("gives old clients the same sentence in both fields", () => {
    expect(v1.gone.status).toBe(410);
    expect(v1.gone.body.error).toBe(v1.gone.body.message);
    expect(v1.gone.headers["Cache-Control"]).toBe("no-store");
    expect(v1.gone.body.error).toContain("npm install -g lynxprompt@5.");
    // Who calls the old API with a script of their own finds the new one, and the page about it
    expect(v1.gone.body.error).toMatch(/ \/api\/v2: https:\/\/geiserx\.github\.io\/LynxPrompt\/usage\/#the-api$/);
    expect(readFileSync(join(ROOT, "docs/usage.md"), "utf8")).toMatch(/^## The API$/m);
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

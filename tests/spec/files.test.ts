// @vitest-environment node
import { createCipheriv } from "node:crypto";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { buildZip } from "../../spec/archive-build.mjs";
import {
  applyEdit, canonicalManifest, checkMerged, changeOf, clashes, consent, planUpdate, readText, serverCheck, shown, GROUPS, isJunk, keyId, kindRule, mayInstall, matchesPattern, open, pathRule, readJson, readZip, Refused, setProblems, sha256, validManifest, byBytes, moveEntry, oldChecksum, proposedPlace,
  type InstallGroup, type Manifest, type PathProblem,
} from "./reference";

const result = (run: () => unknown) => {
  try {
    return { value: run() };
  } catch (error) {
    if (error instanceof Refused) return { error: error.code, details: error.details };
    throw error;
  }
};
const sorted = (list: PathProblem[]) => [...list].sort((a, b) => byBytes(a.path, b.path));

describe("paths.json", () => {
  const spec = readJson("paths.json");
  const make = (segments: { repeat: string; times: number }[]) => segments.map((s) => s.repeat.repeat(s.times)).join("/");

  it("is a file that every JSON parser takes, like all others here", () => {
    for (const name of readdirSync("spec", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"))) {
      JSON.parse(readText(name), (_, value) => {
        if (typeof value === "string") expect(value, name).toBe(value.toWellFormed());
        return value;
      });
    }
  });

  it("accepts every accepted path", () => {
    const paths = [...spec.accepted, ...spec.acceptedGenerated.map((c: any) => make(c.segments))];
    expect(paths.map((p) => [p, pathRule(p)])).toEqual(paths.map((p) => [p, null]));
  });

  it("refuses every refused path with the rule it names", () => {
    const cases = [...spec.refused, ...spec.refusedGenerated.map((c: any) => ({ ...c, path: c.utf16 ? String.fromCharCode(...c.utf16) : make(c.segments) }))];
    expect(cases.map((c) => [c.path, pathRule(c.path)])).toEqual(cases.map((c) => [c.path, c.rule]));
    for (const c of spec.refusedBytes) {
      const zip = buildZip({ entries: [{ nameHex: c.hex, text: "a" }] });
      expect(result(() => readZip(zip, "edit"))).toMatchObject({ error: "path_refused", details: { paths: [{ rule: c.rule }] } });
    }
  });

  it("has an example for every rule", () => {
    const seen = new Set([...spec.refused, ...spec.refusedGenerated, ...spec.sets.flatMap((s: any) => s.refused)].map((c) => c.rule));
    expect([...spec.rules, ...spec.setRules].map((r: any) => r.id).filter((id: string) => !seen.has(id))).toEqual([]);
  });

  it("judges sets and edits by the combined result", () => {
    for (const c of spec.sets) expect(sorted(setProblems(c.paths)), c.paths.join()).toEqual(sorted(c.refused));
    for (const c of spec.edits.cases) {
      const got = result(() => applyEdit(c.base, c.deleted, c.zip));
      if (c.result) expect(got).toEqual({ value: c.result });
      else if (c.editRefused) expect(got).toEqual({ error: "edit_refused", details: c.editRefused });
      else expect(got).toEqual({ error: "path_refused", details: { paths: c.refused } });
    }
  });

  it("counts the limits of an edit on the version that results", () => {
    for (const c of spec.edits.limits.cases) {
      const base = Array.from({ length: c.base.files }, (_, i) => ({ path: `f${i + 1}.md`, size: c.base.bytesEach }));
      expect(result(() => checkMerged(base, c.deleted, c.zip)), JSON.stringify(c)).toEqual(c.refused ? { error: "limit_exceeded", details: c.refused } : { value: c.result });
    }
  });

  it("knows junk from other files", () => {
    expect(spec.junk.junk.filter((p: string) => !isJunk(p))).toEqual([]);
    expect(spec.junk.notJunk.filter(isJunk)).toEqual([]);
    expect(spec.junk.junk.map(pathRule).filter(Boolean)).toEqual([]);
  });
});

describe("archive.json", () => {
  const spec = readJson("archive.json");
  const zipOf = (c: any) => (c.bytesHex ? Buffer.from(c.bytesHex, "hex") : buildZip(c.recipe));

  it.each(spec.cases.map((c: any) => [c.name, c]) as [string, any][])("%s", (_name, c: any) => {
    const got = result(() => readZip(zipOf(c), c.use, c.kind)) as any;
    if (c.expect.error) {
      expect(got.error).toBe(c.expect.error);
      expect(got.details).toEqual(c.expect.details);
      return;
    }
    expect(got.error, JSON.stringify(got.details)).toBeUndefined();
    if (c.expect.files) expect(got.value.map((f: any) => ({ path: f.path, executable: f.executable }))).toEqual(c.expect.files);
    if (c.expect.fileCount) expect(got.value).toHaveLength(c.expect.fileCount);
    if (c.expect.unpackedBytes) expect(got.value.reduce((n: number, f: any) => n + f.data.length, 0)).toBe(c.expect.unpackedBytes);
  });

  it("has a case for every rule", () => {
    const seen = new Set(spec.cases.map((c: any) => c.expect.details?.rule));
    expect(spec.rules.map((r: any) => r.id).filter((id: string) => !seen.has(id))).toEqual([]);
  });

  it("makes the same zip every time, and a small one", () => {
    for (const c of spec.cases.filter((x: any) => x.recipe)) {
      const zip = zipOf(c);
      expect(zipOf(c).equals(zip)).toBe(true);
      expect(zip.length, c.name).toBeLessThan(100_000);
    }
  });
});

describe("kinds.json", () => {
  const spec = readJson("kinds.json");

  it("judges every example as it says", () => {
    const judge = (c: any) => kindRule(c.kind, new Map(Object.entries(c.files as Record<string, string>).map(([p, t]) => [p, Buffer.from(t)])));
    expect(spec.examples.map((c: any) => [c.files, judge(c)])).toEqual(spec.examples.map((c: any) => [c.files, c.rule]));
    for (const c of spec.generated.examples) expect(judge({ kind: "skill", files: { "SKILL.md": c.before + c.repeat.repeat(c.times) + c.after } }), c.times).toBe(c.rule);
  });

  it("explains every rule and shows each one", () => {
    const used = new Set(Object.values(spec.kinds as Record<string, { rules: string[] }>).flatMap((k) => k.rules));
    expect([...used].sort()).toEqual(Object.keys(spec.rules).sort());
    expect([...used].filter((r) => !spec.examples.some((c: any) => c.rule === r))).toEqual([]);
    expect(Object.keys(spec.kinds).filter((k) => !spec.examples.some((c: any) => c.kind === k && c.rule === null))).toEqual([]);
  });
});

describe("manifest.json", () => {
  const spec = readJson("manifest.json");

  it("sorts by UTF-8 bytes", () => {
    expect([...spec.ordering.input].sort(byBytes)).toEqual(spec.ordering.sorted);
    expect([...spec.ordering.input].sort()).not.toEqual(spec.ordering.sorted);
  });

  it("writes the canonical text", () => {
    const files = Object.entries(spec.canonical.contents as Record<string, string>).reverse()
      .map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: sha256(text), executable: spec.canonical.executable.includes(path) }));
    expect(canonicalManifest({ format: 1, files })).toBe(spec.canonical.text);
    expect(validManifest(JSON.parse(spec.canonical.text))).toBe(true);
  });

  it("compares and refuses as it says", () => {
    const equal = (a: Manifest, b: Manifest) => canonicalManifest(a) === canonicalManifest(b);
    for (const c of spec.equality) expect(equal(c.a, c.b), c.name).toBe(c.equal);
    for (const c of spec.invalid) expect(validManifest(c.manifest), c.name).toBe(false);
  });
});

describe("sealing.json", () => {
  const spec = readJson("sealing.json");
  const key = (name: string) => Buffer.from(spec.testKeys[name].hex, "hex");

  it("has key ids that belong to the keys", () => {
    for (const name of Object.keys(spec.testKeys)) expect(keyId(key(name)).toString("hex")).toBe(spec.testKeys[name].keyIdHex);
  });

  it("opens every vector, and sealing again gives the same bytes", () => {
    for (const v of spec.vectors) {
      expect(v.boundData).toBe(`${v.table}:${v.column}:${v.rowId}`);
      const sealed = Buffer.from(v.sealedHex, "hex");
      expect(open(sealed, [key("one"), key("two")], v.boundData).toString("utf8"), v.name).toBe(v.plainText);
      expect(sealed.length).toBe(Buffer.byteLength(v.plainText) + spec.overheadBytes);
      const cipher = createCipheriv("aes-256-gcm", key(v.key), Buffer.from(v.nonceHex, "hex")).setAAD(Buffer.from(v.boundData));
      const body = Buffer.concat([cipher.update(v.plainText, "utf8"), cipher.final()]);
      expect(Buffer.concat([Buffer.from([1]), keyId(key(v.key)), Buffer.from(v.nonceHex, "hex"), body, cipher.getAuthTag()]).toString("hex")).toBe(v.sealedHex);
    }
    expect(new Set(spec.vectors.map((v: any) => v.nonceHex)).size).toBe(spec.vectors.length);
  });

  it("does not open what must not open", () => {
    for (const c of spec.mustNotOpen) expect(() => open(Buffer.from(c.sealedHex, "hex"), c.keys.map(key), c.boundData), c.name).toThrow();
  });

  it("seals exactly the columns that database.json marks", () => {
    const tables = readJson("database.json").tables as Record<string, { columns: Record<string, { sealed?: boolean }> }>;
    const marked = Object.entries(tables).flatMap(([t, d]) => Object.entries(d.columns).filter(([, c]) => c.sealed).map(([c]) => `${t}.${c}`));
    expect([...spec.sealedColumns].sort()).toEqual(marked.sort());
    expect(spec.vectors).toContainEqual(expect.objectContaining(spec.keyCheck));
  });
});

describe("install-paths.json", () => {
  const spec = readJson("install-paths.json");
  const groups = Object.entries(spec.agents as Record<string, { groups: InstallGroup[] }>).flatMap(([id, a]) => a.groups.map((g) => ({ id, ...g })));

  it("allows and refuses the examples", () => {
    for (const where of ["project", "user"] as const) {
      for (const c of spec.examples[where].allowed) expect(mayInstall(where, c.kind, c.path, c.name, c.windows), c.path).toBe(true);
      for (const c of spec.examples[where].refused) expect(mayInstall(where, c.kind, c.path, c.name, c.windows), c.path).toBe(false);
    }
  });

  it("proposes a place that is allowed, or none", () => {
    for (const c of spec.defaults.unknownInstructions.examples) expect(proposedPlace(c.file), c.file).toBe(c.proposes);
  });

  it("names a kind, a use and a public source for every group", () => {
    const kinds = Object.keys(readJson("kinds.json").kinds);
    for (const g of groups) {
      expect(kinds).toContain(g.kind);
      expect(g.source, g.id).toMatch(/^https:\/\//);
      expect(g.project.length + g.user.length, `${g.id} ${g.what}`).toBeGreaterThan(0);
      expect(g.user.every((p) => p.startsWith("~/")), g.id).toBe(true);
      if (g.what === "skill") expect([...g.project, ...g.user].every((p) => p.endsWith("/<name>/**")), g.id).toBe(true);
      if (g.kind === "mcp") expect(g.user, g.id).toEqual([]);
    }
    expect(spec.checked).toMatch(/^\d{4}-\d\d-\d\d$/);
  });

  it("never opens a place that runs or configures something else", () => {
    const never = [
      ".git/config", ".git/hooks/pre-commit", ".git/hooks/AGENTS.md", ".github/workflows/AGENTS.md", ".GitHub/WorkFlows/CLAUDE.md", ".claude/hooks/CLAUDE.md", "a/.claude/settings.json", "a/.cursor/hooks.json", "a/.cursor/mcp.json", "a/.mcp.json", "a/.git/config", "a/.github/workflows/a.md", ".github/workflows/a.yml", ".github/workflows/a.md", ".github/actions/a/action.yml", ".husky/pre-commit", ".vscode/tasks.json", ".vscode/settings.json", ".idea/workspace.xml", ".devcontainer/devcontainer.json",
      ".claude/settings.json", ".claude/settings.local.json", ".claude/hooks/a.sh", ".cursor/hooks.json", ".gemini/settings.json", ".codex/config.toml", ".codex/hooks.json", ".envrc", ".env", ".npmrc", "package.json", "Makefile", "Dockerfile", "README.md", "scripts/run.sh", ".gitlab-ci.yml", ".pre-commit-config.yaml",
    ];
    for (const path of never) {
      for (const kind of ["skill", "instructions", "agent", "mcp"]) {
        expect(mayInstall("project", kind, path, kind === "skill" ? "a" : undefined), `${kind} ${path}`).toBe(false);
        expect(mayInstall("user", kind, `~/${path}`, kind === "skill" ? "a" : undefined), `${kind} ~/${path}`).toBe(false);
      }
    }
  });

  it("refuses a set of items that would share a place", () => {
    for (const c of spec.plans) expect(clashes(c.items), JSON.stringify(c.items)).toEqual(c.clash);
  });

  it("keeps the names of files that stand for themselves out of folders that a tool reads whole", () => {
    const names = [...new Set(groups.flatMap((g) => g.project).filter((p) => /^\*\*\/[^/*]+$/.test(p)))].map((p) => p.slice(3));
    expect(names.length).toBeGreaterThan(5);
    // Folders of a tool in which the list lets any file name stand, and that hold no plain instructions
    const whole = groups.filter((g) => g.what !== "instructions").flatMap((g) => g.project).filter((p) => /\/(\*|\*\*\/\*|<name>\/\*\*)(\.md)?$/.test(p)).map((p) => p.replace("**/", "").replace(/\/(\*|<name>).*$/, ""));
    expect(whole.length).toBeGreaterThan(20);
    for (const name of names) {
      expect(mayInstall("project", "instructions", `.notes/a/${name}`), name).toBe(true);
      for (const folder of [...whole, ...spec.ownFile.notBelow.map((f: string) => `.tool/${f}`)]) {
        // Below another folder no pattern of the tool itself takes it
        expect(mayInstall("project", "instructions", `.copy/${folder}/${name}`), `${folder}/${name}`).toBe(false);
        expect(mayInstall("project", "instructions", `.copy/${folder}/a/${name}`), `${folder}/a/${name}`).toBe(false);
      }
    }
  });

  it("covers the default places", () => {
    const place = (pattern: unknown) => `${pattern}`.replace("<name>/**", "tidy/SKILL.md");
    expect(mayInstall("project", "skill", place(spec.defaults.skill.always), "tidy")).toBe(true);
    for (const [agent, pattern] of Object.entries(spec.defaults.skill.whenPresent)) {
      expect(groups.some((g) => g.id === agent && g.what === "skill" && g.project.some((p) => matchesPattern(p, place(pattern), "tidy"))), agent).toBe(true);
    }
    expect(matchesPattern(".agents/skills/<name>/**", ".agents/skills/x/a/b", "x")).toBe(true);
  });
});

describe("tracking.json", () => {
  const spec = readJson("tracking.json");

  it("has the checksum of 4.x", () => {
    for (const c of spec.v4.checksumExamples) expect(oldChecksum(c.text)).toBe(c.checksum);
  });

  it("moves every entry as it says", () => {
    for (const c of spec.move.cases) expect(moveEntry(c.entry, c.disk, c.server, c.conflictFile, c.linked, c.linkedDisk), c.name).toEqual(c.expect);
  });

  it("has a case for every outcome, and an outcome for every state", () => {
    expect([...new Set(spec.move.cases.map((c: any) => c.expect.outcome))].sort()).toEqual(Object.keys(spec.move.outcomes).sort());
    const rows = new Set(spec.v5.states.rows.map((r: any) => `${r.local}/${r.server}`));
    for (const local of ["unchanged", "changed", "missing", "copies differ"]) for (const server of ["same", "newer"]) expect(rows).toContain(`${local}/${server}`);
    for (const row of ["any/gone", "any/older"]) expect(rows).toContain(row);
    // Every refusal of both commands for copies has a way out.
    for (const r of spec.v5.states.rows) expect(Boolean(r.withTarget), `${r.local}/${r.server}`).toBe(r.local === "copies differ");
  });

  it("plans the files of an update", () => {
    for (const c of spec.v5.updates.cases) expect(planUpdate(c.tracked, c.disk, c.next), c.name).toEqual(c.expect);
  });

  it("explains every key of the new file and allows its targets", () => {
    for (const item of spec.v5.example.items) {
      for (const key of Object.keys(item)) expect(spec.v5.fields).toHaveProperty(key);
      for (const key of ["id", "kind", "version", "collectionId", "updatedAt", "targets", "files"]) expect(item).toHaveProperty(key);
      expect(validManifest({ format: 1, files: item.files.map(({ local: _local, ...f }: any) => f) })).toBe(true);
      for (const t of item.targets) {
        const name = item.kind === "skill" ? t.split("/").at(-1) : undefined;
        expect(mayInstall("project", item.kind, item.kind === "skill" ? `${t}/SKILL.md` : t, name), t).toBe(true);
      }
    }
  });
});

describe("client.json", () => {
  const spec = readJson("client.json");

  it("judges servers, consent and output as it says", () => {
    expect(spec.server.cases.map((c: any) => [c.address, serverCheck(c.address)])).toEqual(spec.server.cases.map((c: any) => [c.address, c.expect]));
    for (const c of spec.consent.cases) expect(consent(c), c.what).toBe(c.expect);
    for (const c of spec.consent.changes) expect(changeOf(c.agreed, c.version), JSON.stringify(c)).toBe(c.change);
    for (const c of spec.output.cases) expect(shown(c.text, c.ci), JSON.stringify(c.text)).toBe(c.shown);
  });

  it("asks for every group that a program can run", () => {
    const uses = new Set(GROUPS.map((g) => `${g.kind}/${g.what}`));
    for (const use of uses) {
      const [kind, group] = use.split("/");
      const answer = consent({ mine: false, kind, group, change: "first", terminal: true, exact: false });
      expect(answer, use).toBe(use === "instructions/instructions" ? "go" : "ask");
    }
    expect(uses.size).toBe(6);
  });

  it("names the id pattern of the API", () => {
    const id = new RegExp(YAML.parse(readText("openapi.yaml")).components.schemas.Id.pattern);
    expect(spec.ids.good.filter((i: string) => !id.test(i))).toEqual([]);
    expect(spec.ids.bad.filter((i: string) => id.test(i))).toEqual([]);
  });

  it("has the three exit codes", () => {
    expect(Object.keys(spec.exitCodes)).toEqual(["0", "1", "2"]);
  });
});

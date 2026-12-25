// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import rules from "../../spec/migration/rules.json";
import sealing from "../../spec/sealing.json";
import types from "../../spec/migration/types.json";
import * as reference from "../spec/reference";
import { publicRepositoryPath } from "@/lib/repository-path";
import { mayInstall } from "../../packages/core/src";
import { publicPathBefore } from "@/server/import/public-path";
import {
  acceptsLost, handoffs, importedFile, importId, latest, mayStayPublic, nameWasPublic, newAddresses, repairVersions, signInResult, TYPES,
  type OldType, type SignInAccount,
} from "@/server/import/rules";

vi.setConfig({ testTimeout: 60_000 });

const key = Buffer.from(sealing.testKeys.one.hex, "hex");
const stopOf = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

describe("the import rules follow every example", () => {
  it("ids", () => {
    for (const c of rules.ids.examples) expect(importId(key, c.what as "personal", c.source)).toBe(c.id);
  });

  it.each(rules.versions.examples.map((c) => [c.name, c] as const))("versions: %s", (_name, c) => {
    const stored = c.stored.map((v) => ({ id: v.id, version: v.version, content: v.text }));
    const item = "tpl0000000000000000000001";
    if (c.expect.stop) return expect(stopOf(() => repairVersions(item, c.pointer, c.text, stored))).toBe(c.expect.stop);
    const { current, added } = repairVersions(item, c.pointer, c.text, stored);
    const got = stored.map((v) => [v.id, v.version, v.content]);
    if (added) got.push([importId(key, "version", `${item}:${current}`), current, c.text]);
    expect({ versions: got.sort((a, b) => Number(a[1]) - Number(b[1])), current, pointerDiffers: c.pointer !== current }).toMatchObject({
      versions: c.expect.versions, current: c.expect.current, pointerDiffers: c.expect.pointerDiffers,
    });
  });

  it("versions: more of them than a call takes arguments", () => {
    const stored = Array.from({ length: 200_000 }, (_, i) => ({ id: `v${i}`, version: i + 1, content: "a" }));
    expect(repairVersions("t", 1, "b", stored)).toEqual({ current: 200_001, added: true });
  });

  it("the date of an added version", () => {
    for (const c of rules.versions.dateExamples) expect(latest([c.itemUpdatedAt, ...c.storedAt])).toBe(c.addedAt);
  });

  it.each(types.fitExamples.map((c) => [`${c.type} ${c.oldPath}`, c] as const))("files: %s", (_name, c) => {
    expect(importedFile(c.type as OldType, c.text, c.oldPath, types.fitExamplesItemId)).toEqual({ kind: c.kind, file: c.file, folder: c.folder, fits: c.fits });
  });

  it("visibility", () => {
    for (const c of rules.visibility.examples) expect(mayStayPublic({ ...c, type: c.type as OldType }, c.fits), JSON.stringify(c)).toBe(c.public);
    const { examples, itemId } = rules.visibility.fileName;
    for (const c of examples) {
      expect(publicPathBefore(c.oldPath), String(c.oldPath)).toBe(c.publicPath);
      expect(nameWasPublic(c.type as OldType, c.oldPath, c.file, itemId), JSON.stringify(c)).toBe(c.wasPublic);
    }
  });

  it("tokens that wait in a login", () => {
    for (const c of rules.tokens.handoffs.examples) {
      const logins = c.logins.map((l, i) => ({ id: `cli-${i}`, apiTokenId: l.apiTokenId, userId: l.userId, waiting: l.token !== null }));
      if (c.expect.stop) expect(stopOf(() => handoffs(logins, c.tokens)), c.name).toBe(c.expect.stop);
      else {
        const { revoked, missing } = handoffs(logins, c.tokens);
        expect({ revoked: [...revoked], missing: missing.length }, c.name).toEqual(c.expect);
      }
    }
  });

  it("sign-in", () => {
    for (const c of rules.signIn.examples) expect(signInResult(c.account as SignInAccount, c.source, c.target), c.name).toBe(c.result);
    for (const c of rules.signIn.addresses.cases) expect(newAddresses(c.old)).toEqual(c.new);
    for (const c of rules.signIn.accepting) expect(acceptsLost(c.lost, c.accepted), JSON.stringify(c)).toBe(c.expect === "go");
  });
});

/** Old paths from pieces that matter: folders and files of every tool, in other capitals, below other folders. */
const FOLDERS = ["", "work/", ".claude/agents/", ".Claude/Agents/", "a/.codex/agents/", ".codex/agents/x/", ".github/agents/", ".kiro/agents/", ".cursor/rules/", "x/.Cursor/rules/deep/", ".gemini/commands/", ".github/prompts/", ".clinerules/", ".clinerules/workflows/", ".junie/", ".claude/", ".github/", ".git/", "../", "/", "a\\b\\", "agents/", "x.claude/agents/", ".gemini/", ".vscode/", ".codex/", ".agents/skills/a/", ".firebender/rules/", ".notes/x/", ".notes/agents/", "x/.claude/rules/", "x/.claude/agents/", "x/.github/", "x/.opencode/commands/"];
const FILES = ["", "AGENTS.md", "agents.md", "CLAUDE.md", "copilot-instructions.md", "Copilot-Instructions.md", "guidelines.md", ".md", "a.md", "a.mdc", "a.MD", "a.toml", "a.agent.md", "a.prompt.md", "a.json", "mcp.json", ".mcp.json", "MCP.json", "settings.json", "config.toml", "opencode.json", "SKILL.md", ".cursorrules", ".rules", ".clinerules", ".DS_Store", "con.md", "project.mdc", "project_rules.md", "tpl1.txt", "x y .md", ".aider.conf.yml", "kilo.jsonc", "firebender.json"];
const PATHS = [null, ...FOLDERS.flatMap((d) => FILES.map((f) => d + f))];
const TEXTS = ["", "Text.\n", "---\nname: tidy\ndescription: Tidies.\n---\n", "---\nname: 7\n---\n", '{"mcpServers":{}}', '{"mcpServers":{},"a":1}'];

describe("the frozen copies", () => {
  it("shows the public path that 4.x showed", () => {
    for (const path of PATHS) expect(publicPathBefore(path), String(path)).toBe(publicRepositoryPath(path));
  });

  // One type for every rule that several of them share
  const types = new Map((Object.keys(TYPES) as OldType[]).map((t) => [`${TYPES[t].kind} ${TYPES[t].file} ${TYPES[t].ext}`, t]));
  const installs = new Map<string, boolean>();
  const canInstall = (place: string) => installs.get(place) ?? installs.set(place, mayInstall("project", "instructions", place)).get(place)!;

  it.each([...types.values()])("names a file of type %s like the reference, and only lets a client install what fits", (type) => {
    let unfit = 0;
    for (const path of PATHS) {
      // Only these kinds look into the text
      for (const text of TYPES[type].kind === "instructions" ? ["Text.\n"] : TEXTS) {
        const got = importedFile(type, text, path, "tpl1");
        const label = `${type} ${path} ${text}`;
        const want = reference.importedFile(type, text, path, "tpl1");
        if (got.file !== want.file || got.kind !== want.kind || got.folder !== want.folder || got.fits !== want.fits) expect(got, label).toEqual(want);
        if (got.fits) continue;
        unfit++;
        if (got.kind !== "instructions") expect.fail(label);
        if (/^\.codex\/agents\/[^/]+$/.test(path ?? "")) continue;
        for (const place of [got.file, `${got.folder ?? ""}/${got.file}`.replace(/^\//, "")]) if (canInstall(place)) expect.fail(`${label}: ${place}`);
      }
    }
    expect(unfit).toBeGreaterThan(100);
  });
});

// @vitest-environment node
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import client from "../../spec/client.json";
import installPaths from "../../spec/install-paths.json";
import tracking from "../../spec/tracking.json";
import types from "../../spec/migration/types.json";
import { importedFile, type OldType } from "@/server/import/rules";
import { AGENTS, kindRule, manifestOf, proposePlace, whatOf, type FileContent } from "../../packages/core/src";
import { isId, type Item } from "../../packages/client/src/api";
import { moveOf, oldChecksum, readOldTracking } from "../../packages/client/src/old";
import { projectFolder, Workspace } from "../../packages/client/src/places";
import { Problem } from "../../packages/client/src/problem";
import { check } from "../../packages/client/src/look";
import { judgeServer } from "../../packages/client/src/server";
import { commandText, forCi, visible } from "../../packages/client/src/text";
import { changeOf, clashes, consentFor, decide, planUpdate, readTracking, serverState, spellings, trackingText, type Entry } from "../../packages/client/src/tracking";
import { put } from "./serve";

// Every case of spec/ that is about a client.

const file = (path: string, text: string, executable = false): FileContent => ({ path, data: Buffer.from(text), executable });

describe("client.json", () => {
  it.each(client.server.cases)("$address is $expect", ({ address, expect: verdict }) => expect(judgeServer(address).verdict).toBe(verdict));
  it.each(client.consent.cases)("consent: $what", ({ expect: answer, terminal, ...c }) => {
    const got = consentFor(c as any);
    // Nobody answers a question without a terminal
    expect(got === "ask" && !terminal ? "refuse" : got).toBe(answer);
  });
  it.each(client.consent.changes)("agreed $agreed, version $version: $change", ({ agreed, version, change }) => expect(changeOf(agreed, version)).toBe(change));
  it("shows every text as `output` says", () => {
    for (const c of client.output.cases) expect(c.ci ? forCi(visible(c.text)) : visible(c.text)).toBe(c.shown);
  });
  it("knows ids", () => {
    expect(client.ids.good.filter((id) => !isId(id))).toEqual([]);
    expect(client.ids.bad.filter(isId)).toEqual([]);
  });
});

describe("tracking.json", () => {
  const { v4, v5, move } = tracking;
  it("has the checksum of 4.x", () => {
    for (const { text, checksum } of v4.checksumExamples) expect(oldChecksum(text)).toBe(checksum);
  });
  it("reads and writes the example", () => {
    const read = readTracking(JSON.stringify(v5.example), v5.example.server);
    expect(JSON.parse(trackingText(read.server, read.items))).toEqual(v5.example);
  });
  it.each(v5.states.rows)("$local here, $server on the server", (row) => {
    const means: Record<string, string> = {
      "nothing": "nothing", "nothing, and say that the files are changed": "say changed", "write the new version": "write", "write the files again": "write",
      "refuse and name the files": "refuse", "refuse and name every copy": "refuse copies", "nothing, and say so": "say gone", "refuse, and say so": "refuse gone", "refuse, and say how to go on": "refuse older",
      "refuse: a missing item is not a deletion": "refuse missing", "save with `version` as base": "save",
      "write the server's version over the named copy, after asking": "write named", "write the new version to every copy, after asking for each changed one": "write all",
      "save the named copy with `version` as base, then write the saved version to the other copies": "save named",
    };
    for (const local of row.local === "any" ? ["unchanged", "changed", "missing", "copies differ"] : [row.local]) {
      for (const command of ["pull", "push"] as const) {
        expect(decide(command, local as any, row.server as any, false), command).toBe(means[row[command]]);
        const named = (row as { withTarget?: Record<string, string> }).withTarget?.[command];
        if (named) expect(decide(command, local as any, row.server as any, true), `${command} with a target`).toBe(means[named]);
      }
    }
  });
  it("tells an older version on the server from a newer one", () => {
    expect([null, 1, 2, 3].map((version) => serverState({ version: 2 }, version === null ? null : { version }))).toEqual(["gone", "older", "same", "newer"]);
  });
  it.each(v5.updates.cases as any[])("update: $name", (c) => expect(planUpdate(c.tracked, c.disk, c.next, true)).toEqual(c.expect));

  it.each(v5.spellings.cases)("spelling: $name", (c) => expect(spellings(c.linked, c.server, c.here)).toEqual(c.refuse));

  it.each(move.cases as any[])("from 4.x: $name", (c) => {
    const [entry] = readOldTracking(JSON.stringify({ version: "1", blueprints: [c.entry] }));
    const files = c.server && [file(c.server.file, c.server.text), ...(c.server.moreFiles ? [file("scripts/run.sh", "echo hi\n", true)] : [])];
    const server = c.server && { files, item: { ...c.server, files: manifestOf(files).files, mine: true, name: "x", repositoryPath: null } as Item };
    const bytes = (text: string | null | undefined) => (typeof text === "string" ? Buffer.from(text) : null);
    const moved = moveOf(entry, bytes(c.disk), server, { conflictFile: c.conflictFile, linked: c.linked as Entry | undefined, linkedDisk: bytes(c.linkedDisk) });
    expect({ outcome: moved.outcome, link: moved.link }).toEqual(c.expect);
  });
});

describe("migration/types.json", () => {
  const { types: known, fitExamples, fitExamplesItemId } = types;
  it.each(fitExamples as any[])("an owner can still get an imported $type from $oldPath", (c) => expect(kindRule(c.kind, [file(c.file, c.text)])).toBeNull());
  it("and any type with any text", () => {
    for (const type of Object.keys(known)) for (const text of ["", "x", "{", "---\nname: a\n---\n", "---\nname: a\ndescription: b\n---\n", '{"mcpServers":{}}']) for (const path of [null, "a.md", "x/a.toml", ".mcp.json", ".claude/agents/a.md", "../a"]) {
      const { kind, file: name } = importedFile(type as OldType, text, path, fitExamplesItemId);
      expect(kindRule(kind, [file(name, text)]), `${type} ${path} ${text}`).toBeNull();
    }
  });
});

describe("install-paths.json", () => {
  it("takes no place outside of the folders of a person", () => {
    const base_ = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-places-")));
    try {
      put(base_, { "outside/SKILL.md": "x", "home/x": "" });
      const home = join(base_, "home");
      const ws = Workspace.open(home, true, { HOME: home, USERPROFILE: home }, "linux");
      for (const typed of ["~/../outside", "~/a/../../outside", "../outside", "%APPDATA%/x"]) {
        expect(ws.target(typed), typed).toBeNull();
        expect(() => check({ cwd: home, user: true, what: [typed] }, { HOME: home, USERPROFILE: home }, "linux"), typed).toThrow(/lies outside/);
      }
    } finally {
      fs.rmSync(base_, { recursive: true, force: true });
    }
  });
  it("checks a named place alone, however large the project is", () => {
    const project = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-places-")));
    try {
      const skill = "---\nname: tidy\ndescription: d\n---\n";
      put(project, { ".git/x": "", "AGENTS.md": "x", "..notes/AGENTS.md": "x", ".agents/skills/tidy/SKILL.md": skill, ".agents/skills/tidy/more/a.md": "x", "docs/deep/CLAUDE.md": "x" });
      const named = (...what: string[]) => check({ cwd: project, what }).map((c) => [c.target, c.problems]);
      expect(named("AGENTS.md", "docs", ".agents/skills/tidy/more/a.md")).toEqual([["AGENTS.md", []], ["docs/deep/CLAUDE.md", []], [".agents/skills/tidy", []]]);
      expect(named("..notes/AGENTS.md")).toEqual([["..notes/AGENTS.md", []]]);
      for (let i = 0; i <= 20_000; i++) fs.mkdirSync(join(project, "many", String(i)), { recursive: true });
      expect(() => check({ cwd: project })).toThrow(/Name the places/);
      expect(named("AGENTS.md", "docs")).toEqual([["AGENTS.md", []], ["docs/deep/CLAUDE.md", []]]);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);
  it("names the folder where the targets of a result start", () => {
    const base_ = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-places-")));
    try {
      const env = { HOME: join(base_, "home"), USERPROFILE: join(base_, "home") };
      put(base_, { "git/.git/x": "", "git/AGENTS.md": "x", "git/a/b/x": "", "linked/.lynxprompt/x": "", "linked/a/x": "", "plain/a/AGENTS.md": "x", "home/x": "" });
      for (const [cwd, root] of [["git/a/b", "git"], ["git", "git"], ["linked/a", "linked"], ["plain/a", "plain/a"]]) expect(projectFolder(join(base_, cwd), env), cwd).toBe(join(base_, root));
      for (const cwd of ["git/a/b", "plain/a"].map((c) => join(base_, c))) {
        expect(check({ cwd }, env).map((c) => fs.existsSync(join(projectFolder(cwd, env), c.target)))).toEqual([true]);
      }
      // The home folder is no project
      expect(() => projectFolder(env.HOME, env)).toThrow(Problem);
    } finally {
      fs.rmSync(base_, { recursive: true, force: true });
    }
  });
  it("finds what lies in the folders of a person on Windows, under one name each", () => {
    const home = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-places-")));
    try {
      const APPDATA = join(home, "AppData", "Roaming");
      put(home, { "AppData/Roaming/Zed/AGENTS.md": "x", "AppData/Roaming/devin/AGENTS.md": "x", ".codex/AGENTS.md": "x", ".agents/skills/tidy/SKILL.md": "---\nname: tidy\ndescription: d\n---\n" });
      const env = { USERPROFILE: home, HOME: home, APPDATA };
      expect(check({ cwd: home, user: true }, env, "win32").map((c) => [c.target, c.problems]).sort()).toEqual([["%APPDATA%/Zed/AGENTS.md", []], ["%APPDATA%/devin/AGENTS.md", []], ["~/.agents/skills/tidy", []], ["~/.codex/AGENTS.md", []]]);
      const ws = Workspace.open(home, true, env, "win32");
      for (const typed of ["%APPDATA%/Zed/AGENTS.md", "~/AppData/Roaming/Zed/AGENTS.md", join(APPDATA, "Zed", "AGENTS.md")]) expect(ws.target(typed), typed).toBe("%APPDATA%/Zed/AGENTS.md");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  it.each(installPaths.plans)("plan of $items.length items", ({ items, clash }) => expect(clashes(items).ids).toEqual(clash));
  it.each(installPaths.defaults.unknownInstructions.examples)("proposes a place for $file", ({ file: name, proposes }) => expect(proposePlace("instructions", name)).toBe(proposes));

  // `--for`: the place is one that this agent reads, and one that the rules allow
  const names = { skill: "SKILL.md", instructions: "AGENTS.md", agent: "reviewer.md", mcp: ".mcp.json" } as const;
  const places = Object.fromEntries([...AGENTS.keys()].map((agent) => [agent, Object.fromEntries((Object.keys(names) as (keyof typeof names)[]).map((kind) => {
    const files = [file(names[kind], kind === "skill" ? "---\nname: tidy\ndescription: d\n---\n" : "x")];
    try {
      return [kind, Workspace.open(tmpdir(), false).defaults({ kind, name: "x", repositoryPath: null } as Item, files, agent).targets[0]];
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return [kind, null];
    }
  }))]));
  it("finds the place of each agent", () => {
    for (const [agent, found] of Object.entries(places)) for (const [kind, target] of Object.entries(found)) {
      if (target === null) continue;
      const path = kind === "skill" ? `${target}/SKILL.md` : (target as string);
      expect(whatOf("project", kind as Item["kind"], path, "tidy"), `${agent} ${kind} ${path}`).not.toBeNull();
    }
    expect(places["claude-code"]).toEqual({ skill: ".claude/skills/tidy", instructions: ".claude/rules/AGENTS.md", agent: ".claude/agents/reviewer.md", mcp: ".mcp.json" });
    expect(places.codex).toMatchObject({ skill: ".agents/skills/tidy", instructions: "AGENTS.md" });
  });
});

describe("a command in a message", () => {
  const windows = process.platform === "win32";
  // How each shell runs a file with commands. PowerShell 5 reads UTF-8 only behind a byte order mark
  const shells = { bash: ["bash"], zsh: ["zsh", "-f"], pwsh: ["pwsh", "-NoProfile", "-File"], powershell: ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"] };
  const found = Object.entries(shells).filter(([name]) => (name === "powershell" || name === "pwsh" || !windows) && spawnSync(name, [name.startsWith("p") ? "-Help" : "--version"]).status === 0);
  it("is tried in a shell", () => expect(found.map(([name]) => name)).toContain(windows ? "powershell" : "bash"));
  it.runIf(!windows && found.some(([name]) => name === "pwsh")).each(["it's $(node -v).md", "a' $(node -v) b' c", "it\u2019s 'mine' $(node -v)\u2019"])("runs nothing in PowerShell on Linux and macOS: %s", (word) => {
    const command = commandText("pull", { what: [word] }).slice(1, -1).replace(/^lynxp pull /, "");
    const ran = spawnSync("pwsh", ["-NoProfile", "-Command", `& "${process.execPath}" -e "console.log(process.argv.slice(1).join(String()))" -- ${command}`], { encoding: "utf8" });
    expect(ran.stdout.trimEnd(), ran.stderr).toBe(word);
  }, 60_000);
  it.each(found)("reaches the client word for word in %s", (name, [program, ...args]) => {
    const folder = fs.mkdtempSync(join(tmpdir(), "lynxp-shell-"));
    try {
      const power = name.startsWith("p");
      const words = ["own file.md", "it's mine.md", "it\u2019s mine.md", "$(node -v).md", "$HOME.md", "a`b.md", "a,b.md", "@x.md", "<note>", "a;b&c|d.md", "wow!.md", "\u201ca\u201d.md"];
      // No form with both kinds of quotes fits all, so there it is the shell of the system
      if (power === windows) words.push("it's $(node -v).md", "it\u2019s 'mine' $HOME.md");
      const [script, out] = [join(folder, power ? "run.ps1" : "run.sh"), join(folder, "out.json")];
      put(folder, { "args.cjs": `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)))` });
      const command = commandText("pull", { what: words, note: "$(node -v)" }).slice(1, -1).replace(/^lynxp /, "");
      fs.writeFileSync(script, `${power ? "\ufeff& " : ""}"${process.execPath}" "${join(folder, "args.cjs")}" ${command}\n`);
      const ran = spawnSync(program, [...args, script], { encoding: "utf8" });
      expect(fs.existsSync(out), ran.stderr).toBe(true);
      expect(JSON.parse(fs.readFileSync(out, "utf8"))).toEqual(["pull", ...words, "--note", "$(node -v)"]);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);
});

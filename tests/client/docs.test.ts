// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as client from "../../packages/client/src";
import { OFFICIAL } from "../../packages/client/src/server";
import { CLI } from "./serve";

// Every command, option, exit code and name in the pages of the client is one that it has.
const PAGES = ["cli/README.md", "packages/client/README.md", "docs/usage.md"];

const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LYNXPROMPT_CONFIG_DIR: "unused" } as unknown as NodeJS.ProcessEnv;
const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
const help = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args, "--help"], { env, encoding: "utf8" });
const optionsOf = (text: string) => new Set([...text.matchAll(/(?<![\w-])--?[a-z][a-z-]*/g)].map((m) => m[0]));
const commands = new Map([...help().matchAll(/^ {2}([a-z]+) {2,}/gm)].map(([, name]) => [name, optionsOf(help(name))]));

function unknown(text: string): string[] {
  const wrong: string[] = [];
  for (const line of text.split(/\n|(?=\blynxp)/)) {
    for (const [, name, rest] of line.matchAll(/\blynxp(?:rompt(?:@\d+)?)? ([a-z][a-z-]*)([^#`"|]*)/g)) {
      if (!commands.has(name)) wrong.push(name);
      else for (const [option] of rest.matchAll(/(?<=\s)--?[a-z][a-z-]*/g)) if (!commands.get(name)!.has(option)) wrong.push(`${name} ${option}`);
    }
  }
  return wrong;
}

describe("the pages of the client", () => {
  it("are read against the real commands (control)", () => {
    expect([...commands.keys()]).toEqual(["login", "logout", "pull", "push", "status", "diff", "check", "mcp"]);
    expect(unknown("lynxp wizard\nlynxp push a --yes --nope # --more\n`lynxp check --json`\nnpx lynxprompt@5 sync")).toEqual(["wizard", "push --nope", "sync"]);
  });

  it("offers --json for every command but mcp, which speaks JSON by itself", () => {
    expect([...commands].filter(([, options]) => !options.has("--json")).map(([name]) => name)).toEqual(["mcp"]);
    expect(run("mcp", "--json", "--help").status).toBe(0);
  });

  it.each(PAGES)("%s names only commands and options that exist", (page) => {
    const text = readFileSync(page, "utf8");
    // "lynxp shows", "lynxp uses": a sentence about the program puts its name in code
    expect(unknown(text.replaceAll("`lynxp` ", ""))).toEqual([]);
    const loose = [...text.matchAll(/`(--[a-z][a-z-]*)[^`]*`/g)].map((m) => m[1]).filter((o) => ![...commands.values()].some((c) => c.has(o)));
    expect(loose).toEqual([]);
  });

  it("the page of the CLI names every command, and every old one answers with one line", () => {
    const text = readFileSync("cli/README.md", "utf8");
    for (const name of commands.keys()) expect(text).toContain(`| \`lynxp ${name}`);
    const old = /The commands (.*?) are gone/.exec(text)![1].match(/[a-z]+(?=`)/g)!;
    expect(old.length).toBe(14);
    for (const name of old) {
      const { status, stdout, stderr } = run(name, "--some", "option");
      expect([name, status, stdout, stderr.trim().split("\n").length], name).toEqual([name, 2, "", 1]);
      expect(unknown(stderr), name).toEqual([]);
    }
  });

  it("the help of mcp shows the same entry as its page, and the usage page leads there", () => {
    const entry = /^\{ "mcpServers": .*$/m.exec(readFileSync("cli/README.md", "utf8"))![0];
    expect(JSON.parse(entry).mcpServers.lynxprompt).toEqual({ command: "npx", args: ["-y", "lynxprompt", "mcp"] });
    expect(help("mcp")).toContain(entry);
    for (const text of [help("mcp"), readFileSync("docs/usage.md", "utf8")]) expect(text).toContain("https://github.com/GeiserX/LynxPrompt/blob/main/cli/README.md#mcp");
    expect(readFileSync("cli/README.md", "utf8")).toMatch(/^### mcp\r?$/m);
  });

  it("the help of login and its page name the server that nobody has to name", () => {
    expect(help("login")).toContain(`${OFFICIAL} at first.`);
    expect(readFileSync("cli/README.md", "utf8")).toContain(`the first login goes to ${OFFICIAL}`);
  });

  it("the page that approves a login names the command as a person types it", () => {
    // The short name, and the only one of the snap and the ready-made programs. That one is also in the form with npx
    const names = [...readFileSync("src/app/signin/page.tsx", "utf8").matchAll(/<code>([^<]* login)<\/code>/g)].map((m) => m[1]);
    expect(names).toEqual(["lynxp login", "lynxprompt login"]);
    expect(readFileSync("docs/usage.md", "utf8")).toContain(names[0]);
    expect(readFileSync("src/lib/commands.ts", "utf8")).toContain(names[1]);
  });

  it("the page of the client names only what it exports", () => {
    const text = readFileSync("packages/client/README.md", "utf8");
    const table = text.slice(text.indexOf("| Function"), text.indexOf("## What a caller"));
    const names = [...table.matchAll(/^\| (.*?) \|/gm)].flatMap((m) => [...m[1].matchAll(/`(\w+)`/g)].map((n) => n[1]));
    expect(names.length).toBeGreaterThan(6);
    for (const name of names) expect(client, name).toHaveProperty(name);
  });
});

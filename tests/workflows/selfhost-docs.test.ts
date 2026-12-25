// @vitest-environment node
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// An operator sets what env.example and docs/configuration.md name. A name that
// nothing reads is a setting that silently does nothing, and a setting that no
// page names cannot be found. So the three are compared here.
const root = process.cwd();
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const sources = (dir: string) => readdirSync(resolve(root, dir), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`);

/** The website reads these, and it is not in this tree yet. */
const WEBSITE = ["APP_NAME", "CONTACT_EMAIL", "TERMS_FILE", "PRIVACY_FILE", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "UMAMI_SCRIPT_URL", "NEXT_PUBLIC_UMAMI_WEBSITE_ID", "UMAMI_WEBSITE_IDS_BY_HOST"];
/** The image, Next.js or the platform sets these. */
const NOT_FOR_OPERATORS = ["NODE_ENV", "NEXT_RUNTIME", "NEXT_PHASE", "APP_REVISION"];
/** Names of 4.x. The start looks for them only to point at the upgrade guide. */
const OLD_NAMES = ["DATABASE_URL_USERS", "DB_USERS_HOST"];

/** Every variable that the server and its commands read, by name. */
function readByTheCode(): string[] {
  const vars = new Set([...WEBSITE, "DATA_ENCRYPTION_KEY", "DATA_ENCRYPTION_KEY_PREVIOUS"]); // the names of the keys stand in spec/sealing.json
  for (const file of [...sources("src/server"), "src/lib/client-ip.ts"]) {
    const text = read(file);
    for (const m of text.matchAll(/(?:\benv\.|\b(?:need|signIn|oneOf|runtimeEnv)\(")([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]);
    for (const m of text.matchAll(/\bclient\("([A-Z]+)"\)/g)) for (const name of [`ENABLE_${m[1]}_OAUTH`, `${m[1]}_CLIENT_ID`, `${m[1]}_CLIENT_SECRET`]) vars.add(name);
    if (/\btmpdir\(\)/.test(text)) vars.add("TMPDIR"); // Node reads it
  }
  for (const name of [...NOT_FOR_OPERATORS, ...OLD_NAMES]) vars.delete(name);
  return [...vars].sort();
}

/** What only the compose files read, from .env. */
function readByCompose(): string[] {
  const vars = new Set<string>();
  for (const file of ["docker-compose.selfhost.yml", "docker-compose.upgrade.yml", "docker-compose.mailpit.yml"]) {
    for (const m of read(file).matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]);
  }
  return [...vars].filter((name) => !readByTheCode().includes(name)).sort();
}

const all = () => [...readByTheCode(), ...readByCompose()].sort();

describe("the settings", () => {
  const lines = read("env.example").split("\n");
  const offered = lines.flatMap((line, i) => {
    const name = line.match(/^#?([A-Z][A-Z0-9_]+)=/)?.[1];
    return name ? [{ name, above: lines[i - 1] }] : [];
  });

  it("are found by the extractor", () => {
    expect(readByTheCode().length).toBeGreaterThan(40);
    expect(readByCompose()).toEqual(["DB_OWNER_PASSWORD", "LISTEN", "MAILPIT_PORT"]);
  });

  it("stand in env.example once each, and nothing else does", () => {
    expect(offered.map((o) => o.name).sort()).toEqual(all());
  });

  it("have one line of explanation each in env.example", () => {
    for (const { name, above } of offered) expect(above, name).toMatch(/^# (?!-)\S.*[^.]$/);
  });

  it("have no value in env.example that could pass for a secret", () => {
    for (const line of lines) if (/^#?[A-Z_]*(PASSWORD|SECRET|KEY|PREVIOUS)=/.test(line)) expect(line).toMatch(/=$/);
  });

  it("are all in docs/configuration.md, and nothing else is", () => {
    const page = read("docs/configuration.md");
    const named = new Set([...page.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]));
    // The guide for the upgrade says what those of the import are for
    const wanted = all().filter((name) => !name.startsWith("IMPORT_"));
    expect(wanted.filter((name) => !named.has(name))).toEqual([]);
    const rows = [...page.matchAll(/^\| (`[A-Z].*?) \|/gm)].flatMap((m) => [...m[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((n) => n[1]));
    expect(rows.length).toBeGreaterThan(25);
    expect(rows.filter((name) => !wanted.includes(name))).toEqual([]);
  });

  it("have the names that the other pages use", () => {
    const names = new Set(all());
    const guide = read("UPGRADING.md");
    const inGuide = [...guide.matchAll(/\bIMPORT_[A-Z_]+[A-Z]\b/g)].map((m) => m[0]);
    expect(new Set(inGuide).size).toBeGreaterThan(5);
    expect(inGuide.filter((name) => !names.has(name))).toEqual([]);
    for (const file of ["docs/getting-started.md", "docs/backup.md", "docs/kubernetes.md", "docs/troubleshooting.md"]) {
      const written = [...read(file).matchAll(/(?:^|[ `])([A-Z][A-Z0-9]*_[A-Z0-9_]+)(?==|`)/gm)].map((m) => m[1]);
      expect(written.filter((name) => !names.has(name) && !["KEYS"].includes(name)), file).toEqual([]);
    }
  });
});

describe("the pages for operators", () => {
  it("state the CLI's real default URL", () => {
    const cliDefault = read("cli/src/config.ts").match(/DEFAULT_API_URL = "([^"]+)"/)![1];
    // The pages say it as "the hosted instance, `<url>`" or "... at `<url>`".
    const claims = readdirSync(resolve(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .flatMap((name) => [...read(`docs/${name}`).matchAll(/hosted instance(?:'s API)?(?:,| at) `(https?:\/\/[^`]+)`/g)].map((m) => m[1]));
    expect(claims.length, "docs/*.md default URL claims not found").toBeGreaterThan(1);
    for (const claim of claims) expect(claim).toBe(cliDefault);
  });
});

// A person pastes a whole block. When one command fails, the shell of a person goes
// on with the next line, and that one may delete or overwrite something.
describe("the blocks of the pages for operators", () => {
  const PAGES = ["README.md", "UPGRADING.md", "docs/getting-started.md", "docs/backup.md", "docs/kubernetes.md", "docs/troubleshooting.md"];
  const PROGRAMS = ["base64", "cat", "curl", "date", "docker", "grep", "helm", "kubectl", "mkdir", "mv", "openssl", "rm", "sed", "tar"];
  const blocks = (file: string) => [...read(file).matchAll(/^( *)```sh\n([\s\S]*?)^\1```$/gm)].map(([, indent, code]) => code.replaceAll(new RegExp(`^${indent}`, "gm"), ""));

  /** Runs a block with programs that only write down how they were called. One of them fails. */
  function calls(code: string, fails = ""): string[] {
    const home = mkdtempSync(join(tmpdir(), "pasted-"));
    try {
      for (const folder of ["bin", "at", "at/copy"]) mkdirSync(join(home, folder));
      for (const file of ["log", "at/lynxprompt.dump"]) appendFileSync(join(home, file), "");
      for (const name of PROGRAMS) {
        const really = name === "mkdir" ? 'exec /bin/mkdir -p "$HOME/made"' : "exit 0";
        writeFileSync(join(home, "bin", name), `#!/bin/sh\ncall="${name} $*"\necho "$call" >> "$HOME/log"\n[ "$call" != "$FAILS" ] || exit 1\n${really}\n`);
        chmodSync(join(home, "bin", name), 0o755);
      }
      // `cd` has to find the folder that the block made. A guard with `!` lets the block go on when nothing is found
      const script = `set -o pipefail\nOLD=old NEW=new\nold() { docker compose -f old.yml "$@"; }\ncd() { :; }\n${code.replaceAll(/^! /gm, "")}`;
      const ran = spawnSync("/bin/bash", ["-c", script], { cwd: join(home, "at"), encoding: "utf8", env: { HOME: home, PATH: join(home, "bin"), FAILS: fails.replaceAll("~", home) } as unknown as NodeJS.ProcessEnv });
      expect(ran.stderr, code).not.toMatch(/not found|syntax error/);
      return readFileSync(join(home, "log"), "utf8").replaceAll(home, "~").split("\n").filter(Boolean);
    } finally {
      rmSync(home, { recursive: true });
    }
  }

  it.each(PAGES)("stop at the first command that fails: %s", (file) => {
    const all = blocks(file);
    expect(all.length).toBeGreaterThan(0);
    for (const code of all) {
      const whole = calls(code);
      whole.forEach((call, i) => {
        if (/^(openssl|date) /.test(call)) return; // a part of a text that the block writes
        const after = calls(code, call).filter((c) => !whole.slice(0, i + 1).includes(c) && !/^(openssl|date) /.test(c));
        // The two ends of a pipe start together
        const pipes = code.split("\n").filter((line) => / \| /.test(line));
        const program = (c = "\0") => c.split(" ")[0];
        const partner = [whole[i - 1], whole[i + 1]].filter((c) => pipes.some((line) => [c, call].every((end) => line.includes(program(end).replace("docker", "old ")) || line.includes(program(end)))));
        expect(after.filter((c) => !partner.includes(c)), `after "${call}" failed in\n${code}`).toEqual([]);
      });
    }
  }, 60_000);
});

describe("CLI package", () => {
  it("ships the license text", () => {
    // npm packs a LICENSE at the package root even outside "files"; the root
    // LICENSE is outside cli/, so the published package had none.
    expect(read("cli/LICENSE")).toBe(read("LICENSE"));
  });
});

// @vitest-environment node
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// An operator sets what env.example and docs/configuration.md name. A name that
// nothing reads is a setting that silently does nothing, and a setting that no
// page names cannot be found. So the three are compared here.
const root = process.cwd();
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const sources = (dir: string) => readdirSync(resolve(root, dir), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`);

/** The image, Next.js or the platform sets these. */
const NOT_FOR_OPERATORS = ["NODE_ENV", "NEXT_RUNTIME", "NEXT_PHASE", "APP_REVISION"];
/** Names of 4.x. The start looks for them to point at the upgrade guide. */
const OLD_NAMES = ["DATABASE_URL_USERS", "DB_USERS_HOST"];

/** Every variable that the server and its commands read, by name. */
function readByTheCode(): string[] {
  const vars = new Set(["DATA_ENCRYPTION_KEY", "DATA_ENCRYPTION_KEY_PREVIOUS"]); // the names of the keys stand in spec/sealing.json
  for (const file of sources("src").filter((f) => !f.startsWith("src/generated/"))) {
    const text = read(file);
    for (const m of text.matchAll(/(?:\benv\.|\bisOn\(env, "|\b(?:need|signIn|oneOf|runtimeEnv)\(")([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]);
    for (const m of text.matchAll(/\bclient\("([A-Z]+)"\)/g)) for (const name of [`ENABLE_${m[1]}_OAUTH`, `${m[1]}_CLIENT_ID`, `${m[1]}_CLIENT_SECRET`]) vars.add(name);
    for (const m of text.matchAll(/\blegalText\(env, "([A-Z]+)"\)/g)) for (const part of ["FILE", "VERSION"]) vars.add(`${m[1]}_${part}`);
    if (/\btmpdir\(\)/.test(text)) vars.add("TMPDIR"); // Node reads it
  }
  vars.delete("NEXT_PUBLIC_"); // a prefix in a comment
  return [...vars].filter((name) => !NOT_FOR_OPERATORS.includes(name) && !OLD_NAMES.includes(name)).sort();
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
      expect(written.filter((name) => !names.has(name) && !["NEW_KEY", "ON_ERROR_STOP"].includes(name)), file).toEqual([]);
    }
  });
});

describe("the page for developers", () => {
  it("builds the CLI before the tests that run it", () => {
    const [block] = read("docs/development.md").match(/(?<=^## Test\n\n```bash\n)[\s\S]*?(?=^```$)/m)!;
    expect(block).toMatch(/cd cli && npm ci && npm run build[\s\S]*^npx vitest run$/m);
  });
});

describe("the pages for operators", () => {
  it("quote messages that the server really has", () => {
    const messages = [...read("docs/troubleshooting.md").matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1].replace("... is missing a value: ", ""));
    expect(messages.length).toBeGreaterThan(10);
    const code = [...sources("src"), "docker-compose.selfhost.yml"].map(read).join("\n");
    expect(messages.filter((m) => !code.includes(m))).toEqual([]);
  });

  const section = (file: string, heading: string) => read(file).split(/^(?=#+ )/m).find((part) => part.replace(/^#+ /, "").startsWith(`${heading}\n`)) ?? "";

  it("name every file next to compose.yml to save, and to put back in a restore", () => {
    const page = section("docs/configuration.md", "The website");
    const added = [...page.matchAll(/^ +- \.\/([\w.]+):|write this into `([^`]+)`/gm)].map((m) => m[1] ?? m[2]).sort();
    expect(added).toEqual(["compose.override.yml", "legal"]);
    for (const heading of ["Backup and restore", "Restore"]) for (const name of ["compose.yml", ".env", ...added]) expect(section("docs/backup.md", heading), heading).toContain(`\`${name}\``);
  });

  it("say who holds the key of the hosted instance", () => {
    // As the page /security of the server says it
    expect(read("src/app/security/page.tsx")).toContain("holds the key, so its operator could read your files");
    expect(section("README.md", "Features")).toMatch(/\*\*Sealed\.\*\*.*own server, you hold the key.*hosted instance its operator holds it, and could read your files/);
  });

  it("name every other secret of .env where they say how to change the key", () => {
    const secrets = [...read("env.example").matchAll(/^#?(?!NEXT_PUBLIC_|DATA_)([A-Z_]*(?:PASSWORD|SECRET|_KEY))=/gm)].map((m) => m[1]);
    expect(secrets.length).toBeGreaterThan(5);
    const page = section("docs/backup.md", "The other secrets in `.env`");
    expect(secrets.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });

  // What a person asks at this place
  it.each([
    ["README.md", "Quick start", "where the key is", /`DATA_ENCRYPTION_KEY` from the file `\.env`/],
    ["docs/getting-started.md", "Become the admin", "the command with the test mailbox", /`docker compose -f compose\.yml -f compose\.trial\.yml up -d --wait`/],
    ["docs/backup.md", "Backup and restore", "what to do with the test mailbox", /test mailbox.*start command/],
    ["docs/getting-started.md", "Update", "what an empty list means", /`"migrated": \[\]` ?.*right already/],
    ["docs/getting-started.md", "Update", "which version runs", /`docker compose images`/],
    ["docs/getting-started.md", "Update", "how to go back", /old version into `compose\.yml`.*#uninstall.*backup\.md#restore/],
    // One list of the files, on the page about backups. A second one here was incomplete
    ["docs/getting-started.md", "Uninstall", "what else to keep with a backup", /move the dump and \[all other files that a restore needs\]\(backup\.md\)/],
    ["docs/backup.md", "Restore", "what an empty list means", /`"migrated": \[\]`/],
    ["docs/backup.md", "Change the key", "what rewrap prints", /`"ready": true`/],
    ["docs/troubleshooting.md", "Messages at the start", "what to do about a wrong address", /^\| `NEXTAUTH_URL has to be/m],
    ["docs/troubleshooting.md", "Messages at the start", "what to do about a wrong number of proxies", /^\| `TRUSTED_PROXY has to be/m],
    ["docs/troubleshooting.md", "Messages at the start", "what to do about a switch", /^\| `has to be true or false/m],
    ["docs/troubleshooting.md", "The sign-in email does not arrive", "what EDNS means", /`EDNS`.*`SMTP_HOST`.*inside the container.*`compose\.override\.yml`[^]*extra_hosts: \[/],
    ["docs/troubleshooting.md", "The sign-in email does not arrive", "that ESOCKET can be TLS too", /`ESOCKET`: there is no connection, or TLS did not work on it/],
    ["docs/troubleshooting.md", "The sign-in email does not arrive", "what to do without TLS", /`the mail server offers no TLS`.*`SMTP_REQUIRE_TLS=false`/],
    ["docs/getting-started.md", "Open it to others", "whether plain http works", /home network, plain `http:\/\/` works/],
  ])("%s, %s: say %s", (file, heading, _, answer) => {
    expect(section(file, heading)).toMatch(answer);
  });

  it("state the CLI's real default URL", () => {
    const cliDefault = read("packages/client/src/server.ts").match(/OFFICIAL = "([^"]+)"/)![1];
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

  // What people have in a terminal: bash, and zsh on a Mac. Neither looks at the first command of a pipe
  const SHELLS = ["bash", "zsh"].map((name) => [name, ["/bin", "/usr/bin"].map((folder) => join(folder, name)).find(existsSync)] as const);
  const shells = SHELLS.filter(([, path]) => path).map(([name]) => name);
  const shell = (name: string) => SHELLS.find(([other]) => other === name)![1]!;

  it("are tried in both shells in CI", () => {
    if (process.env.CI) expect(shells).toEqual(["bash", "zsh"]);
  });

  /** Runs a block with programs that only write down how they were called. One of them fails. */
  function calls(shellName: string, code: string, fails = ""): string[] {
    const home = mkdtempSync(join(tmpdir(), "pasted-"));
    try {
      for (const folder of ["bin", "at", "at/copy"]) mkdirSync(join(home, folder));
      for (const file of ["log", "at/lynxprompt.dump"]) appendFileSync(join(home, file), "");
      for (const name of PROGRAMS) {
        const really = name === "docker" ? "echo 0" : "exit 0"; // the count of finished imports
        writeFileSync(join(home, "bin", name), `#!/bin/sh\ncall="${name} $*"\nprintf "%s\\n" "$call" >> "$HOME/log"\n[ "$call" != "$FAILS" ] || exit 1\n${really}\n`);
        chmodSync(join(home, "bin", name), 0o755);
      }
      // There is no folder that the block made. A guard with `!` lets the block go on when nothing is found
      const script = `OLD=old NEW=new\nold() { docker compose -f old.yml "$@"; }\ncd() { :; }\n${code.replaceAll(/^! /gm, "")}`;
      const ran = spawnSync(shell(shellName), ["-c", script], { cwd: join(home, "at"), encoding: "utf8", env: { HOME: home, PATH: join(home, "bin"), FAILS: fails.replaceAll("~", home) } as unknown as NodeJS.ProcessEnv });
      expect(ran.stderr, code).not.toMatch(/not found|syntax error/);
      return readFileSync(join(home, "log"), "utf8").replaceAll(home, "~").split("\n").filter(Boolean);
    } finally {
      rmSync(home, { recursive: true });
    }
  }

  it.each(shells.flatMap((name) => PAGES.map((file) => [file, name])))("stop at the first command that fails: %s in %s", (file, name) => {
    const all = blocks(file);
    expect(all.length).toBeGreaterThan(0);
    for (const code of all) {
      const whole = calls(name, code);
      whole.forEach((call, i) => {
        if (/^(openssl|date) /.test(call)) return; // a part of a text that the block writes
        const after = calls(name, code, call).filter((c) => !whole.slice(0, i + 1).includes(c) && !/^(openssl|date) /.test(c));
        expect(after, `after "${call}" failed in\n${code}`).toEqual([]);
      });
    }
  }, 60_000);

  it.each(shells)("remove the volume without a name before its container goes, and look for a finished import before any other: %s", (name) => {
    const all = calls(name, blocks("UPGRADING.md").find((block) => block.includes("FINISHED="))!);
    const at = (part: string) => all.findIndex((call) => call.includes(part));
    const order = [at(" rm --stop --force --volumes old-copy"), at(" down --remove-orphans"), at('count("readyAt")'), at("volume rm")];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBe(0);
  });

  it.each(shells.flatMap((name) => [["whole", name], ["cut off after its list of ids", name]]))("take the only copy of the exports away when the archive is whole, and only then: %s in %s", (state, name) => {
    const home = mkdtempSync(join(tmpdir(), "exports-"));
    try {
      const code = blocks("UPGRADING.md").find((block) => block.includes("exports.part"))!;
      for (const folder of ["bin", "data/4.x/owners"]) mkdirSync(join(home, folder), { recursive: true });
      writeFileSync(join(home, "data/4.x/ids.json"), "{}\n");
      writeFileSync(join(home, "data/4.x/owners/one.zip"), Buffer.alloc(40_000, 7));
      expect(spawnSync("tar", ["-cf", join(home, "whole.tar"), "-C", join(home, "data"), "./4.x/ids.json", "./4.x/owners"]).status).toBe(0);
      const archive = readFileSync(join(home, "whole.tar"));
      writeFileSync(join(home, "sent.tar"), state === "whole" ? archive : archive.subarray(0, 20_000));
      // Docker says that all went well either way
      writeFileSync(join(home, "bin/docker"), '#!/bin/sh\necho "$*" >> "$HOME/log"\ncase "$*" in *" run "*) cat "$HOME/sent.tar" ;; esac\n');
      chmodSync(join(home, "bin/docker"), 0o755);
      const { status } = spawnSync(shell(name), ["-c", code], { cwd: home, env: { HOME: home, PATH: `${join(home, "bin")}:/usr/bin:/bin` } as unknown as NodeJS.ProcessEnv });
      const log = readFileSync(join(home, "log"), "utf8");
      expect([status === 0, log.includes("volume rm"), log.includes(" rm --stop --force --volumes old-postgres old-copy\n"), existsSync(join(home, "exports.tar"))]).toEqual(Array(4).fill(state === "whole"));
    } finally {
      rmSync(home, { recursive: true });
    }
  });
});

describe("CLI package", () => {
  it("ships the license text", () => {
    // npm packs a LICENSE at the package root even outside "files"; the root
    // LICENSE is outside cli/, so the published package had none.
    expect(read("cli/LICENSE")).toBe(read("LICENSE"));
  });
});

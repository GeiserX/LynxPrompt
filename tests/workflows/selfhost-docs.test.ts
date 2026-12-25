// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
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
    expect(readByCompose()).toEqual(["DB_PASSWORD", "LISTEN", "MAILPIT_PORT"]);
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
      expect(written.filter((name) => !names.has(name) && !["OLD_KEY"].includes(name)), file).toEqual([]);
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

describe("CLI package", () => {
  it("ships the license text", () => {
    // npm packs a LICENSE at the package root even outside "files"; the root
    // LICENSE is outside cli/, so the published package had none.
    expect(read("cli/LICENSE")).toBe(read("LICENSE"));
  });
});

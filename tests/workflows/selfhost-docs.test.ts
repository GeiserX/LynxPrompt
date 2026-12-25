// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The self-hosting docs told admins to set variables nothing reads, and left
// out variables the app needs. `src/server/README.md` describes version 5.
// docs/configuration.md, the compose files and the chart still install 4.x.
const root = process.cwd();
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

/** Every variable that the server of version 5 reads, by name. */
function variablesRead(): string[] {
  const vars = new Set(["DATA_ENCRYPTION_KEY", "DATA_ENCRYPTION_KEY_PREVIOUS"]); // the names stand in spec/sealing.json
  for (const file of readdirSync(resolve(root, "src"), { recursive: true, encoding: "utf8" })) {
    // The import has a list of its own, in the shell example
    if (!/\.tsx?$/.test(file) || /^(generated|server\/import)\//.test(file)) continue;
    const text = read(join("src", file));
    for (const m of text.matchAll(/(?:\benv\.|need\("|runtimeEnv\(")([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]);
    if (/\btmpdir\(\)/.test(text)) vars.add("TMPDIR"); // Node reads it
  }
  vars.delete("NEXT_PUBLIC_"); // a prefix in a comment
  for (const m of read("src/server/settings.ts").matchAll(/legalText\(env, "([A-Z]+)"\)/g)) for (const part of ["FILE", "VERSION"]) vars.add(`${m[1]}_${part}`);
  for (const m of read("src/server/settings.ts").matchAll(/client\("([A-Z]+)"\)/g)) for (const name of [`ENABLE_${m[1]}_OAUTH`, `${m[1]}_CLIENT_ID`, `${m[1]}_CLIENT_SECRET`]) vars.add(name);
  // The image, Next.js or the platform sets these
  for (const name of ["NODE_ENV", "NEXT_RUNTIME", "NEXT_PHASE", "APP_REVISION"]) vars.delete(name);
  // Settings of 4.x: the start only points to the upgrade guide then
  for (const name of ["DATABASE_URL_USERS", "DB_USERS_HOST"]) vars.delete(name);
  return [...vars].sort();
}

describe("the settings of version 5", () => {
  const readme = read("src/server/README.md");
  const table = readme.slice(readme.indexOf("## Settings"), readme.indexOf("## Commands"));
  const documented = [...table.matchAll(/^\| (.*?) \|/gm)].flatMap((row) => [...row[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]));

  it("are all in the table", () => {
    expect(variablesRead().length, "the extractor found no variables").toBeGreaterThan(25);
    // Files of 4.x that nothing serves still read these
    const old = /^(APP_LOGO_URL|AUTH_SECRET|DATABASE_URL_(APP|BLOG|SUPPORT|USERS)|FEDERATION_REGISTRY_URL|MOCK|SSO_\w+|STATUS_PAGE_URL|UPLOAD_DIR)$/;
    expect(variablesRead().filter((name) => !old.test(name) && !table.includes(`\`${name}\``))).toEqual([]);
  });

  it("are the only ones in the table", () => {
    expect(documented.length).toBeGreaterThan(20);
    expect(documented.filter((name) => !variablesRead().includes(name))).toEqual([]);
  });
});

describe("the 4.x files that are still in use", () => {
  it("never show two schemas sharing one database", () => {
    const urls = [...read("env.example").matchAll(/DATABASE_URL_(?:APP|USERS|BLOG|SUPPORT)=(\S+)/g)].map((m) => m[1]);
    expect(new Set(urls).size).toBe(4);
  });

  it("hand the app of the development compose file its database and its key, and have no value of their own for them", () => {
    for (const name of ["DATABASE_URL", "DATA_ENCRYPTION_KEY"]) {
      expect(read("docker-compose.yml").match(new RegExp(`^ {6}${name}: .*$`, "gm"))).toEqual([`      ${name}: \${${name}:?${name} must be set}`]);
    }
  });

  it("state the CLI's real default URL", () => {
    const cliDefault = read("packages/client/src/server.ts").match(/OFFICIAL = "([^"]+)"/)![1];
    // The mkdocs pages say it as "the hosted instance, `<url>`" or "... at `<url>`".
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

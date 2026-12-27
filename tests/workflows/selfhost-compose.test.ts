// @vitest-environment node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
const compose = read("docker-compose.selfhost.yml");
const load = (file: string) => parse(read(file), { merge: true });
const { name, services, networks, volumes } = load("docker-compose.selfhost.yml");
const upgrade = load("docker-compose.upgrade.yml");
const mailpit = load("docker-compose.mailpit.yml");

// tests/selfhost runs these files. Here is what a run would not show.
describe("the self-host compose files", () => {
  it("lock every container down", () => {
    const all = [...Object.entries(services), ...Object.entries(upgrade.services).filter(([service]) => service !== "instance")] as [string, any][];
    expect(all.map(([service]) => service)).toEqual(["postgres", "lynxprompt", "instance", "old-postgres", "old-copy"]);
    for (const [service, made] of all) {
      expect(made, service).toMatchObject({ read_only: true, cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"] });
      expect(made.privileged ?? made.network_mode, service).toBeUndefined();
      // The dumps belong to the operator alone, so this one may read them. It may not write
      expect([made.cap_add, made.user === "root"], service).toEqual(service === "old-copy" ? [["DAC_READ_SEARCH"], true] : [undefined, false]);
      for (const place of made.tmpfs ?? []) if (place.startsWith("/tmp")) expect(place, service).toBe("/tmp:size=64m,noexec,nosuid,nodev");
    }
  });

  it("publish no database, and give it a network of its own", () => {
    expect(networks.db).toEqual({ internal: true });
    expect(upgrade.networks.old).toEqual({ internal: true });
    expect([services.postgres.networks, services.instance.networks, upgrade.services["old-postgres"].networks]).toEqual([["db"], ["db"], ["old"]]);
    for (const made of [services.postgres, services.instance, upgrade.services["old-postgres"]]) expect(made.ports).toBeUndefined();
    expect(services.lynxprompt.ports).toEqual(["${LISTEN:-127.0.0.1:3000}:3000"]);
  });

  it("have no default for a secret or for a choice of the operator", () => {
    const { environment } = services.lynxprompt;
    for (const [variable, setting] of [["PGPASSWORD", "DB_PASSWORD"], ["DATA_ENCRYPTION_KEY"], ["NEXTAUTH_SECRET"], ["NEXTAUTH_URL"], ["TRUSTED_PROXY"]]) {
      expect(environment[variable], variable).toMatch(new RegExp(`^\\$\\{${setting ?? variable}:\\?set it in \\.env`));
    }
    for (const value of [services.postgres.environment.POSTGRES_PASSWORD, services.instance.environment.PGPASSWORD]) expect(value).toMatch(/^\$\{DB_OWNER_PASSWORD:\?set it in \.env/);
    // `:-` and `-` are the two ways to write a default
    expect(compose.match(/\$\{\w*(KEY|SECRET|PASSWORD)\w*:?-/g)).toBeNull();
  });

  it("give the login of the owner to the commands, and not to the server", () => {
    // .env has both, and what stands here wins over it
    expect(services.lynxprompt.environment).toMatchObject({ DATABASE_URL: "postgresql://lynxprompt_server@postgres:5432/lynxprompt", DATABASE_OWNER_URL: "", DB_OWNER_PASSWORD: "" });
    expect(services.instance.environment).toMatchObject({ DATABASE_URL: services.lynxprompt.environment.DATABASE_URL, DATABASE_OWNER_URL: "postgresql://lynxprompt@postgres:5432/lynxprompt", DB_OWNER_PASSWORD: "" });
    expect(services.instance.environment.DB_PASSWORD).toBe(services.lynxprompt.environment.PGPASSWORD);
    expect(services.postgres.environment.POSTGRES_USER).toBe("lynxprompt");
  });

  // What Docker makes of the files and of an .env with both logins, not what the files say
  it.each([[[]], [["docker-compose.mailpit.yml"]], [["docker-compose.upgrade.yml"]]])("give the password of the owner to no container but the database and the commands, with %j", (more) => {
    const folder = mkdtempSync(join(tmpdir(), "compose-"));
    try {
      const files = ["docker-compose.selfhost.yml", ...more];
      for (const file of files) copyFileSync(resolve(process.cwd(), file), join(folder, file));
      const [owner, server] = [randomBytes(12).toString("hex"), randomBytes(12).toString("hex")];
      const address = new URL("postgresql://db.example.com/lynxprompt");
      [address.username, address.password] = ["owner", owner];
      const env = { DB_OWNER_PASSWORD: owner, DB_PASSWORD: server, DATABASE_OWNER_URL: address.href, DATA_ENCRYPTION_KEY: "k", NEXTAUTH_SECRET: "s", NEXTAUTH_URL: "http://localhost:3000", TRUSTED_PROXY: "0" };
      writeFileSync(join(folder, ".env"), Object.entries(env).map(([name, value]) => `${name}=${value}\n`).join(""));
      const ran = spawnSync("docker", ["compose", ...files.flatMap((file) => ["-f", file]), "--profile", "instance", "config", "--format", "json"], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME } as unknown as NodeJS.ProcessEnv });
      expect(ran.status, ran.stderr).toBe(0);
      const made = Object.entries(JSON.parse(ran.stdout).services);
      const holding = (secret: string) => made.filter(([, service]) => JSON.stringify(service).includes(secret)).map(([service]) => service).sort();
      expect(made.map(([service]) => service)).toContain("lynxprompt");
      expect(holding(owner)).toEqual(["instance", "postgres"]);
      expect(holding(server)).toEqual(["instance", "lynxprompt"]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("hand every setting of .env to the server and to the commands, and keep the port inside", () => {
    for (const made of [services.lynxprompt, services.instance]) {
      expect(made.env_file).toBe(".env");
      expect(made.environment).toMatchObject({ PORT: "3000", HOSTNAME: "0.0.0.0", TMPDIR: "/data/tmp", NODE_OPTIONS: "--use-openssl-ca", NODE_TLS_REJECT_UNAUTHORIZED: "1" });
    }
  });

  it("run the commands with the image of the server, and only on request", () => {
    expect(services.instance.image).toBe(services.lynxprompt.image);
    expect(services.instance).toMatchObject({ profiles: ["instance"], entrypoint: ["node", "instance.cjs"] });
    expect(services.instance.restart).toBeUndefined();
  });

  it("keep large temporary files on a disk", () => {
    expect(services.lynxprompt.volumes).toContain("tmp:/data/tmp");
    expect(Object.keys(volumes)).toContain("tmp");
    expect(services.lynxprompt.tmpfs).toBeUndefined();
  });

  it("never share a volume with 4.x", () => {
    // Without a name, the folder gives one, and version 5 in the folder of 4.x would open its data
    expect(name).toBe("lynxprompt5");
    expect(upgrade.name).toBeUndefined();
    // A project name from outside wins over that one, so the volumes do not go by it. 4.x never had these names
    expect({ ...volumes, ...upgrade.volumes }).toEqual({ pgdata: { name: "lynxprompt5-pgdata" }, tmp: { name: "lynxprompt5-tmp" }, old: { name: "lynxprompt5-old" }, export: { name: "lynxprompt5-export" } });
    // postgres:18 refuses a volume at /var/lib/postgresql/data
    expect(services.postgres.volumes).toEqual(["pgdata:/var/lib/postgresql"]);
    expect(upgrade.services["old-copy"].volumes).toEqual(["./copy:/copy:ro"]);
  });

  it("hand the import only the uploads, and stop when they are missing", () => {
    expect(upgrade.services.instance.volumes).toEqual([{ type: "bind", source: "./copy/uploads", target: "/copy/uploads", read_only: true, bind: { create_host_path: false } }, "export:/data/export"]);
  });

  it("lock the try-out mailbox down, and publish it on this machine only", () => {
    expect(mailpit.services.mailpit).toMatchObject({ read_only: true, cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"] });
    // It holds working sign-in links
    expect(mailpit.services.mailpit.ports).toEqual(["127.0.0.1:${MAILPIT_PORT:-8025}:8025"]);
    // It has no TLS, and the server sends nothing to such a one without this
    expect(mailpit.services.lynxprompt.environment.SMTP_REQUIRE_TLS).toBe("false");
  });

  it("pin every image to a version", () => {
    for (const { services: made } of [{ services }, upgrade, mailpit]) {
      for (const [service, { image }] of Object.entries(made) as [string, any][]) if (image) expect(image, service).toMatch(/:v?\d+\.\d+(\.\d+)?(-alpine\d+\.\d+)?$/);
    }
    // The dumps go through the same PostgreSQL that the server gets, and that CI tests
    for (const service of ["old-postgres", "old-copy"]) expect(upgrade.services[service].image).toBe(services.postgres.image);
    expect(read("charts/lynxprompt/values.yaml")).toContain(`image: ${services.postgres.image}\n`);
    expect(read(".github/workflows/ci.yml")).toContain(`image: ${services.postgres.image}\n`);
  });

  it("pin an image of ours that exists", async () => {
    const tag = services.lynxprompt.image.replace("drumsergio/lynxprompt:", "");
    expect(tag).toMatch(/^\d+\.\d+\.\d+$/);
    const { status } = await fetch(`https://hub.docker.com/v2/repositories/drumsergio/lynxprompt/tags/${tag}`, { signal: AbortSignal.timeout(15_000) });
    // These files need 5.0.0, so they name it before it is released
    expect(tag === "5.0.0" ? [200, 404] : [200], `drumsergio/lynxprompt:${tag} on Docker Hub`).toContain(status);
  }, 20_000);
});

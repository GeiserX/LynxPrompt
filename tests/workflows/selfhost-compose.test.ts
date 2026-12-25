// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
      expect(made.privileged ?? made.cap_add ?? made.network_mode, service).toBeUndefined();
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
    expect(services.postgres.environment.POSTGRES_PASSWORD).toMatch(/^\$\{DB_PASSWORD:\?/);
    // `:-` and `-` are the two ways to write a default
    expect(compose.match(/\$\{\w*(KEY|SECRET|PASSWORD)\w*:?-/g)).toBeNull();
  });

  it("hand every setting of .env to the server and to the commands, and keep the port inside", () => {
    for (const made of [services.lynxprompt, services.instance]) {
      expect(made.env_file).toBe(".env");
      expect(made.environment).toMatchObject({ PORT: "3000", HOSTNAME: "0.0.0.0", TMPDIR: "/data/tmp" });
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
    // postgres:18 refuses a volume at /var/lib/postgresql/data
    expect(services.postgres.volumes).toEqual(["pgdata:/var/lib/postgresql"]);
    expect(upgrade.services["old-copy"].volumes).toEqual(["./copy:/copy:ro"]);
  });

  it("publish the try-out mailbox on this machine only", () => {
    // It holds working sign-in links
    expect(mailpit.services.mailpit.ports).toEqual(["127.0.0.1:${MAILPIT_PORT:-8025}:8025"]);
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

// @vitest-environment node
import { mkdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openZip } from "../../packages/core/src";
import { fill, FULL, FULL_APP, FULL_BLOG, FULL_SUPPORT, rawRows, tpl, u1, u3, UPLOADS, uploadFolder, using, type Rows } from "../import/fixture";
import { file, skill, type As } from "../server/world";
import { ask, decide, fingerprint, health, OLD, Operator, Page, run, SERVER, signIn, TOKEN, until, users } from "./operator";

// The commands of docs/getting-started.md, docs/backup.md and UPGRADING.md, run
// as they are written against the image that IMAGE names. CI only: it needs
// Docker with folders of this machine, and the ports 3000 and 8025.

vi.setConfig({ testTimeout: 300_000, hookTimeout: 600_000 });

const texts = async (as: As, path: string) => Object.fromEntries(openZip((await ask(as, "GET", path)).bytes, Infinity).map((e) => [e.shown, e.unpack(10_000_000)!.toString("utf8")]));
const ready = (out: string) => JSON.parse(out.slice(out.indexOf("{"))) as { ready: boolean; report: Record<string, any> };

describe.runIf(process.env.IMAGE)("a fresh installation with Docker Compose", () => {
  const start = new Page("docs/getting-started.md");
  const backup = new Page("docs/backup.md");
  const trouble = new Page("docs/troubleshooting.md");
  const operator = new Operator();
  const up = "docker compose up -d --wait";
  let me: As;
  let place: string;
  let item: string;
  const isThere = async () => expect(await texts(me, `/items/${item}/archive`)).toMatchObject({ "a.txt": "made-up text" });

  beforeAll(async () => {
    const [folder, mailbox, begin] = start.take("Install", 3);
    operator.do(folder, mailbox);
    // Without the tables the server ends, and says which command makes them
    expect(operator.try(up).status).not.toBe(0);
    expect(operator.do(...trouble.take("Troubleshooting", 1))).toMatch(/run the command `fresh`/);
    operator.do(begin);
  });
  afterAll(() => {
    expect([...start.left, ...backup.left, ...trouble.left]).toEqual([]);
    operator.try("docker compose --profile instance down --volumes --remove-orphans");
  });

  it("answers, and a person signs in and saves something", async () => {
    expect(await health()).toBe(200);
    me = await signIn("you@example.com");
    place = (await ask(me, "POST", "/collections", { json: { name: "Things" } })).body.id;
    item = (await ask(me, "POST", "/items", { meta: { collectionId: place, kind: "skill" }, archive: skill("tidy-notes", file("a.txt", "made-up text")) })).body.id;
    await isThere();
  });

  it("makes the address of the guide an admin", async () => {
    expect((await ask(me, "GET", "/admin/settings")).status).toBe(404);
    operator.do(...start.take("Become the admin", 1));
    expect((await ask(me, "GET", "/admin/settings")).status).toBe(200);
  });

  it("runs without rights, and keeps temporary files on a disk", () => {
    const said = operator.do(`docker compose exec -T lynxprompt sh -c 'id -u; ! touch /data/x 2>/dev/null && echo closed; grep CapEff /proc/1/status; grep NoNewPrivs /proc/1/status; touch /data/tmp/x && rm /data/tmp/x && grep " /data/tmp " /proc/mounts'`);
    expect(said).toMatch(/^1001\nclosed\nCapEff:\s+0+\nNoNewPrivs:\s+1\n(?!tmpfs)\S+ \/data\/tmp /);
    expect(operator.do("docker compose port postgres 5432 2>&1 || true; docker compose ps --format '{{.Service}} {{.Ports}}'")).not.toMatch(/:\d+->5432/);
    // The network of the database leads nowhere
    expect(operator.try("docker compose exec -T postgres wget -q -T 5 -O /dev/null https://hub.docker.com").status).not.toBe(0);
  });

  it("keeps everything over a restart, an update and a new start", async () => {
    for (const again of ["docker compose restart lynxprompt postgres", `docker compose down && ${up}`, ...start.take("Update", 1)]) {
      operator.do(again, up);
      await isThere();
    }
  });

  it("refuses to begin again on a database that is in use", async () => {
    const { status, err } = operator.try("docker compose run --rm instance fresh");
    expect([status, err]).toEqual([1, expect.stringContaining("This database has rows")]);
    await isThere();
  });

  it.each(["DB_PASSWORD", "DATA_ENCRYPTION_KEY", "NEXTAUTH_SECRET", "NEXTAUTH_URL", "TRUSTED_PROXY"])("does not start without %s, and says what to do", async (name) => {
    const value = operator.get(name)!;
    for (const wrong of [null, ""]) {
      operator.set(name, wrong);
      const { status, err } = operator.try(up);
      operator.set(name, value);
      expect(status).not.toBe(0);
      expect(err).toMatch(new RegExp(`${name} is missing a value: set it in \\.env`));
    }
    await isThere(); // the server that runs goes on
  });

  it("does not start with another key, and goes on with the right one", async () => {
    const key = operator.get("DATA_ENCRYPTION_KEY")!;
    operator.set("DATA_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    expect(operator.try(up).status).not.toBe(0);
    const log = operator.do("docker compose logs --tail 20 lynxprompt");
    expect(log).toContain("DATA_ENCRYPTION_KEY is not the key that this database was written with");
    expect(log).not.toContain(key);
    expect(await health()).not.toBe(200);
    operator.set("DATA_ENCRYPTION_KEY", key);
    operator.do(up);
    await isThere();
  });

  it("takes a new password of the database with the commands of the page", async () => {
    operator.set("DB_PASSWORD", "it's a/new@password:5");
    expect(operator.try(up).status).not.toBe(0);
    operator.do(...trouble.take("`password authentication failed`", 1));
    await isThere();
  });

  it("changes the key while the server runs", async () => {
    const [keys, seal, end] = backup.take("Change the key", 3);
    const before = operator.get("DATA_ENCRYPTION_KEY")!;
    operator.do(keys);
    expect(operator.get("DATA_ENCRYPTION_KEY_PREVIOUS")).toBe(before);
    expect(operator.get("DATA_ENCRYPTION_KEY")).toMatch(/^(?!0{64})[0-9a-f]{64}$/);
    expect(operator.get("DATA_ENCRYPTION_KEY")).not.toBe(before);
    expect(ready(operator.do(seal)).ready).toBe(true);
    operator.do(end);
    expect(operator.read(".env")).not.toContain(before);
    await isThere();
  });

  it("comes back from a backup, and only into an empty database", async () => {
    operator.do(...backup.take("Back up", 1));
    const [restore] = backup.take("Restore", 1);
    expect(operator.try(restore).status).not.toBe(0);
    await isThere();
    operator.do("docker compose down --volumes", restore);
    await isThere();
  });
});

const guide = new Page("UPGRADING.md");

/** A 4.x installation in its own folder, with made-up data in every table. */
async function old(operator: Operator, compose: string, env: string, edit: (text: string) => string, databases: Record<string, { service: string; url: (host: string) => string; rows: Rows }>, app: string) {
  mkdirSync(operator.path("lynxprompt"));
  const response = await fetch(`https://raw.githubusercontent.com/GeiserX/LynxPrompt/v${OLD}/${compose}`);
  expect(response.status).toBe(200);
  operator.write(`lynxprompt/${compose}`, edit(await response.text()));
  operator.write("lynxprompt/.env", `NEXTAUTH_SECRET=made-up-secret-of-4x\n${env}`);
  const run4 = (command: string) => operator.do(`docker compose -f "${operator.home}/lynxprompt/${compose}" ${command}`).trim();
  run4("up -d --wait");
  await until("4.x answers", async () => (await health()) === 200);
  const host = (service: string) => run("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", run4(`ps -q ${service}`)).trim();
  const urls = Object.fromEntries(Object.entries(databases).map(([name, { service, url }]) => [name, () => url(host(service))]));
  for (const [name, { rows }] of Object.entries(databases)) await using(urls[name](), (db) => fill(db, rows, true));
  run4(`cp ${uploadFolder()}/. ${app}:/data/uploads`);
  return { run4, urls };
}

const throwAway = (operator: Operator, compose: string) => {
  operator.cwd = operator.home;
  operator.try("docker compose -f lynxprompt5/compose.yml -f lynxprompt5/compose.upgrade.yml --profile instance down --volumes --remove-orphans");
  operator.try(`docker compose -f lynxprompt/${compose} down --volumes`);
};
describe.runIf(process.env.IMAGE)(`the upgrade from ${OLD}`, () => {
  const compose = "docker-compose.selfhost.yml";
  const operator = new Operator();
  let installed: Awaited<ReturnType<typeof old>>;
  let before: Rows;
  let files: string[];
  let load: string;
  const oldFiles = () => ["lynxprompt_pgdata", "lynxprompt_uploads"].map(fingerprint);

  beforeAll(async () => {
    installed = await old(operator, compose, "DB_PASSWORD=made-up-password\n", (text) => text.replace(/(drumsergio\/lynxprompt:)\S+/, `$1${OLD}`), {
      users: { service: "postgres", url: (host) => `postgresql://lynxprompt:made-up-password@${host}:5432/lynxprompt_users`, rows: users },
    }, "lynxprompt");
    before = (await rawRows(installed.urls.users())).rows;
    [load] = guide.take("4. Import and compare", 2);
  });
  afterAll(() => throwAway(operator, compose));

  it("copies 4.x without a change to it", () => {
    operator.do(...guide.take("1. Prepare the new folder", 1));
    decide(operator);
    operator.do(...guide.take("2. Freeze 4.x", 1), ...guide.take("3. Copy", 1));
    files = oldFiles();
  });

  it("stops at a copy that is not whole, and at people who could not sign in", async () => {
    const whole = readFileSync(operator.path("copy/users.dump"));
    operator.do("head -c 5000 copy/users.dump > copy/cut && mv copy/cut copy/users.dump");
    expect(operator.try(load).status).not.toBe(0);
    expect(operator.do("docker compose -f compose.yml -f compose.upgrade.yml logs old-copy")).toContain("copy/users.dump is not a complete dump. Make it again.");
    operator.write("copy/users.dump", whole);
    const { status, err } = operator.try(load);
    expect([status, err]).toEqual([1, expect.stringContaining("sign_in_lost")]);
    // The new server does not open on what is there
    expect(operator.try("docker compose up -d --wait").status).not.toBe(0);
    expect(await health()).not.toBe(200);
    operator.do("docker compose stop lynxprompt");
  });

  it("brings everything over, and compares it", () => {
    operator.set("IMPORT_ACCEPT_LOST", "1");
    const { ready: done, report } = ready(operator.do(load));
    expect(done).toBe(true);
    expect(report).toMatchObject({ sign_in_lost: 1, passkey_accounts: 2 });
    for (const table of ["User", "Account", "ApiToken", "UserTemplate", "UserTemplateVersion", "Hierarchy"]) expect(report.rows[table], table).toBe(FULL[table].length);
  });

  it("opens with the people, their items and their tokens", async () => {
    operator.do(`curl -fsSL -o compose.override.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.mailpit.yml`, ...guide.take("5. Open version 5", 1));
    const me = await signIn("one@example.com");
    expect((await ask(me, "GET", "/me")).body.account).toMatchObject({ id: u1, email: "one@example.com" });
    for (const as of [me, { bearer: TOKEN }]) expect(Object.values(await texts(as, `/items/${tpl(1)}/archive`))).toEqual(["Same\n"]);
    expect(Object.values(await texts(me, `/items/${tpl(9)}/archive`))).toEqual(["New text\n"]);
    expect((await ask(me, "GET", `/items/${tpl(10)}`)).error).toBe("not_found"); // of somebody else
    const link = await fetch(`${SERVER}/blueprints/${tpl(1)}`, { headers: { cookie: `next-auth.session-token=${me.cookie}` }, redirect: "manual" });
    expect([link.status, link.headers.get("location")]).toEqual([307, expect.stringContaining(tpl(1))]);
  });

  it("hands out the exports, and takes the copies away", () => {
    operator.do(...guide.take("6. Save the exports, and tidy up", 1), "mkdir exports && tar -xf exports.tar -C exports");
    const zip = (name: string) => openZip(readFileSync(operator.path("exports/4.x", name)), Infinity);
    expect(operator.do("ls exports/4.x/owners").split("\n")).toEqual(expect.arrayContaining([`${u1}.zip`, `${u3}.zip`]));
    expect(zip(`owners/${u1}.zip`).length).toBeGreaterThan(1);
    const face = zip("operator.zip").find((e) => e.name?.endsWith(`avatars/${u1}/face.png`));
    expect(face?.unpack(1000)).toEqual(UPLOADS[`avatars/${u1}/face.png`]);
    expect(Object.keys(JSON.parse(operator.read("exports/4.x/ids.json")))).toContain("sign_in_lost");
    expect(run("docker", "volume", "ls", "-q", "--filter", "name=lynxprompt5_").trim().split("\n").sort()).toEqual(["lynxprompt5_pgdata", "lynxprompt5_tmp"]);
  });

  it("goes back to 4.x, where nothing has changed", async () => {
    expect(oldFiles()).toEqual(files);
    operator.do(...guide.take("Go back to 4.x", 1));
    await until("4.x answers", async () => (await health()) === 200);
    expect((await (await fetch(`${SERVER}/api/health`)).json()).version).toBe(OLD);
    expect((await rawRows(installed.urls.users())).rows).toEqual(before);
  });
});

describe.runIf(process.env.IMAGE)(`the upgrade from ${OLD} with four PostgreSQL containers`, () => {
  const compose = "docker-compose.yml";
  const operator = new Operator();
  const database = (name: string, rows: Rows) => ({ service: `postgres-${name}`, url: (host: string) => `postgresql://lynxprompt_${name}:made-up-password@${host}:5432/lynxprompt_${name}`, rows });

  beforeAll(async () => {
    const passwords = ["APP", "USERS", "BLOG", "SUPPORT"].map((name) => `POSTGRES_${name}_PASSWORD=made-up-password\n`).join("");
    await old(operator, compose, `${passwords}ENABLE_BLOG=true\nENABLE_SUPPORT_FORUM=true\n`, (text) => text.replace(/build:\n\s+context: \.\n\s+dockerfile: Dockerfile\n/, `image: drumsergio/lynxprompt:${OLD}\n`), {
      users: database("users", users), app: database("app", FULL_APP), blog: database("blog", FULL_BLOG), support: database("support", FULL_SUPPORT),
    }, "app");
  });
  afterAll(() => throwAway(operator, compose));

  it("brings all four over, also after an import that was thrown away", () => {
    operator.do(...guide.take("1. Prepare the new folder", 1));
    decide(operator);
    for (const name of ["IMPORT_BLOG_URL", "IMPORT_SUPPORT_URL"]) operator.set(name, null);
    operator.set("IMPORT_ACCEPT_LOST", "1");
    operator.do(...guide.take("Other 4.x setups", 1));
    const [load, discard] = guide.take("4. Import and compare", 2);
    for (const again of [false, true]) {
      if (again) operator.do(discard);
      const { ready: done, report } = ready(operator.do(load));
      expect(done).toBe(true);
      expect(report.rows).toMatchObject({ User: 5, BlogPost: 2, SupportPost: 1, SupportComment: 2 });
    }
    // A second import into the same database is refused
    expect(operator.try(load).status).toBe(1);
  });

  it("has run every command of the guide, together with the one before", () => {
    expect(guide.left).toEqual([]);
  });
});

// @vitest-environment node
import { mkdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openZip } from "../../packages/core/src";
import { fill, FULL, FULL_APP, FULL_BLOG, FULL_SUPPORT, rawRows, tpl, u1, u3, UPLOADS, using, type Rows } from "../import/fixture";
import { file, skill, type As } from "../server/world";
import { ask, decide, fingerprint, health, login, made, modes, nothingLeft, OLD, Operator, Page, run, SERVER, signIn, texts, TOKEN, until, uploads, users } from "./operator";

// The commands of docs/getting-started.md, docs/backup.md and UPGRADING.md, run
// as they are written against the image that IMAGE names. CI only: it needs
// Docker with folders of this machine, and the ports 3000 and 8025.

vi.setConfig({ testTimeout: 300_000, hookTimeout: 600_000 });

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
  const [throwAway] = start.take("Uninstall", 1);
  const isThere = async () => expect(await texts(me, `/items/${item}/archive`)).toMatchObject({ "a.txt": "made-up text" });

  beforeAll(async () => {
    nothingLeft();
    const [folder, begin, plain, trial] = start.take("Install", 4);
    expect(plain.trim()).toBe(up);
    operator.do(folder);
    // Without the tables the server ends, and says which command makes them
    expect(operator.try(up).status).not.toBe(0);
    expect(operator.do(...trouble.take("Troubleshooting", 1))).toMatch(/run the command `fresh`/);
    operator.do(begin, trial);
  });
  afterAll(() => {
    // First of all: what stays here would be in the way of the next installation
    operator.try("docker compose --profile instance down --volumes --remove-orphans");
    expect([...start.left, ...backup.left, ...trouble.left]).toEqual([]);
  });

  it("answers, and a person signs in and saves something", async () => {
    expect(await health()).toBe(200);
    me = await signIn("you@example.com");
    place = (await ask(me, "POST", "/collections", { json: { name: "Things" } })).body.id;
    item = (await ask(me, "POST", "/items", { meta: { collectionId: place, kind: "skill" }, archive: skill("tidy-notes", file("a.txt", "made-up text")) })).body.id;
    await isThere();
  });

  const page = "docs/configuration.md";
  const ownTerms = () => {
    const [override] = new Page(page).take("The website", 1, "yaml");
    operator.write("compose.override.yml", override);
    operator.do("mkdir -p legal && echo 'Our own terms' > legal/terms.md && chmod -R a+rX legal");
    operator.set("TERMS_FILE", "/legal/terms.md");
  };

  it("starts with legal files and the try-out mailbox together", async () => {
    ownTerms();
    expect(operator.try("docker compose -f compose.yml -f compose.trial.yml up -d --wait").status).not.toBe(0);
    operator.do(/`(docker compose -f [^`]*compose\.override\.yml[^`]*)`/.exec(readFileSync(page, "utf8"))![1]);
    expect(await (await fetch(`${SERVER}/terms`)).text()).toContain("Our own terms");
    expect(operator.do("docker compose exec -T lynxprompt printenv SMTP_HOST")).toBe("mailpit\n");
    operator.set("TERMS_FILE", null);
    operator.do("rm -r legal compose.override.yml && docker compose -f compose.yml -f compose.trial.yml up -d --wait");
  });

  it("goes back to the settings of the operator without the try-out mailbox", () => {
    expect(operator.do("docker compose exec -T lynxprompt printenv SMTP_HOST")).toBe("mailpit\n");
    operator.do(`${up} --remove-orphans`);
    expect(operator.try("docker compose exec -T lynxprompt printenv SMTP_HOST").out.trim()).toBe("");
    expect(operator.do("docker compose ps --services").trim().split("\n").sort()).toEqual(["lynxprompt", "postgres"]);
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

  it("gives the server a login that cannot change a table, and not the one of the owner", () => {
    const env = operator.do("docker compose exec -T lynxprompt env");
    expect(env).toContain(operator.get("DB_PASSWORD"));
    expect(env).not.toContain(operator.get("DB_OWNER_PASSWORD"));
    const asServer = (sql: string) => operator.try(`docker compose exec -T postgres psql -h 127.0.0.1 -U lynxprompt_server -d lynxprompt -tAc '${sql}'`);
    expect(asServer('SELECT count(*) > 0 FROM "User"').out).toBe("t\n");
    for (const sql of ["CREATE TABLE x (y int)", 'DROP TABLE "User"', 'TRUNCATE "User"', "DELETE FROM _prisma_migrations"]) expect(asServer(sql), sql).toMatchObject({ status: 1, err: expect.stringMatching(/permission denied|must be owner/) });
  });

  it("keeps everything over a restart, a stop, an update and a new start", async () => {
    for (const again of ["docker compose restart lynxprompt postgres", `docker compose down && ${up}`, ...start.take("Stop and start", 1), ...start.take("Update", 1)]) {
      operator.do(again, up);
      await isThere();
    }
  });

  it("refuses to begin again on a database that is in use", async () => {
    const { status, err } = operator.try("docker compose run --rm instance fresh");
    expect([status, err]).toEqual([1, expect.stringContaining("This database has rows")]);
    await isThere();
  });

  it.each(["DB_PASSWORD", "DB_OWNER_PASSWORD", "DATA_ENCRYPTION_KEY", "NEXTAUTH_SECRET", "NEXTAUTH_URL", "TRUSTED_PROXY"])("does not start without %s, and says what to do", async (name) => {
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
    operator.set("DATA_ENCRYPTION_KEY", made(32));
    expect(operator.try(up).status).not.toBe(0);
    const log = operator.do("docker compose logs --tail 20 lynxprompt");
    expect(log).toContain("DATA_ENCRYPTION_KEY is not the key that this database was written with");
    expect(log).not.toContain(key);
    expect(await health()).not.toBe(200);
    operator.set("DATA_ENCRYPTION_KEY", key);
    operator.do(up);
    await isThere();
  });

  it("takes new passwords of the database with the commands of the page", async () => {
    const migrate = "docker compose run --rm instance migrate";
    operator.set("DB_PASSWORD", `it's a/${made()}@b:5`); // an address could not hold this as it is
    expect(operator.try(up).status).not.toBe(0);
    expect(operator.do("docker compose logs --tail 20 lynxprompt")).toContain("a new password run `migrate`");
    const [change, login] = trouble.take("`The database does not take the login in DATABASE_OWNER_URL`", 2);
    operator.do(login);
    await isThere();
    operator.set("DB_OWNER_PASSWORD", `it's/${made()}@c:6`);
    expect(operator.try(migrate)).toMatchObject({ status: 1, err: expect.stringContaining("does not take the login in DATABASE_OWNER_URL") });
    operator.do(change, migrate, up);
    await isThere();
  });

  it("changes the key while the server is stopped", async () => {
    const [keys, seal] = backup.take("Change the key", 2);
    const before = operator.get("DATA_ENCRYPTION_KEY")!;
    operator.do(keys);
    expect(operator.get("DATA_ENCRYPTION_KEY_PREVIOUS")).toBe(before);
    expect(operator.get("DATA_ENCRYPTION_KEY")).toMatch(/^(?!0{64})[0-9a-f]{64}$/);
    expect(operator.get("DATA_ENCRYPTION_KEY")).not.toBe(before);
    expect(await health()).toBe(0);
    // A second change before the end of the first would lose the old key
    const both = operator.read(".env");
    expect(operator.try(keys).status).not.toBe(0);
    expect(operator.read(".env")).toBe(both);
    expect(ready(operator.do(seal)).ready).toBe(true);
    expect(operator.do("stat -c %a .env")).toBe("600\n");
    expect(operator.read(".env")).not.toContain(before);
    await isThere();
  });

  it("comes back from a backup, and only into an empty database", async () => {
    operator.do(...backup.take("Back up", 1));
    const [restore, goOn] = backup.take("Restore", 2);
    expect(operator.try(restore).status).not.toBe(0);
    await isThere();
    // A database that is not empty: its index has a name that the dump needs, so the restore fails late
    operator.do("docker compose down --volumes && docker compose up -d --wait postgres");
    const tables = () => operator.do(`docker compose exec -T postgres psql -U lynxprompt -tAc "SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class WHERE relnamespace = 'public'::regnamespace"`);
    operator.do(`docker compose exec -T postgres psql -U lynxprompt -c 'CREATE TABLE other (id int)' -c 'CREATE UNIQUE INDEX "User_pkey" ON other (id)'`);
    const other = tables();
    const { status, err } = operator.try(restore);
    expect([status === 0, err]).toEqual([false, expect.stringContaining("User_pkey")]);
    expect(tables()).toBe(other);
    expect(await health()).toBe(0);
    operator.do(throwAway, restore);
    await isThere();
    // The second block does nothing to an empty database, which a restore still needs empty
    operator.do(throwAway);
    expect(operator.try(goOn)).toMatchObject({ status: 1, err: expect.stringContaining('"Instance" does not exist') });
    // The terminal closes when the data is in, and before the server has its login
    expect(operator.try(`docker() { case "$*" in *"instance migrate") return 1 ;; esac; command docker "$@"; }\n${restore}`).status).toBe(1);
    expect(operator.try("docker compose up -d --wait").status).not.toBe(0);
    expect(operator.try(restore)).toMatchObject({ status: 1, err: expect.stringContaining("already exists") });
    // By now Docker waits a while between two starts of the server. Compose calls a container unhealthy that it finds in between
    const server = operator.do("docker compose ps --all --quiet lynxprompt").trim();
    await until("the server has failed for a while", async () => Number(run("docker", "inspect", "-f", "{{.RestartCount}}", server)) >= 8);
    operator.do(goOn, goOn);
    await isThere();
  });

  it("comes back in another folder with nothing but the files that the page names", async () => {
    ownTerms();
    operator.do(up, ...backup.take("Back up", 1));
    const [named] = /Put `lynxprompt\.dump` into one folder.*$/m.exec(readFileSync("docs/backup.md", "utf8"))!;
    const files = new Set([...named.matchAll(/`([a-z.]+)`/g)].map((m) => m[1]));
    // The test mailbox goes too, although the command does not name its file
    operator.do("docker compose -f compose.yml -f compose.override.yml -f compose.trial.yml up -d --wait", throwAway);
    const [restore] = backup.take("Restore", 2);
    expect(operator.do("docker ps --all --quiet --filter label=com.docker.compose.project=lynxprompt5; docker volume ls --quiet --filter name=lynxprompt5-; docker network ls --quiet --filter name=lynxprompt5_")).toBe("");
    operator.do(`mkdir ../other && cp -R ${[...files].join(" ")} ../other && cd ../other`, restore);
    await until("the restored server answers", async () => (await health()) === 200);
    expect(await (await fetch(`${SERVER}/terms`)).text()).toContain("Our own terms");
    await isThere();
    // The dump has the sign-ins of its day
    const [end] = backup.take("End all sign-ins", 1);
    const closed = restore.replace(/ &&\ndocker compose up -d --wait\s*$/, "\n");
    expect(closed).not.toBe(restore);
    const sql = (text: string) => operator.do(`docker compose exec -T postgres psql -U lynxprompt -qtA -v ON_ERROR_STOP=1 <<'EOF'\n${text}\nEOF`).trim();
    const left = () => sql('SELECT (SELECT count(*) FROM "Session"), (SELECT count(*) FROM "VerificationToken")');
    // Before the site opens, as the page says, and with a link in it that nobody has used
    operator.do(throwAway, closed);
    sql(`INSERT INTO "VerificationToken" VALUES ('you@example.com', 'made-up', now() + interval '1 hour')`);
    expect(await health()).toBe(0);
    expect(left()).toMatch(/^[1-9]\d*\|1$/);
    // A failure in between leaves the site closed
    expect(operator.try(end.replace('"CliSession"', '"NoSuchTable"')).status).not.toBe(0);
    expect(await health()).toBe(0);
    expect(left()).toMatch(/^[1-9]\d*\|1$/);
    for (let again = 0; again < 2; again++) {
      operator.do(end);
      expect(left()).toBe("0|0");
      expect((await ask(me, "GET", "/me")).status).toBe(401);
    }
  });
});

const guide = new Page("UPGRADING.md");

/** The password of every 4.x database here. */
const PASSWORD = made();

/** A 4.x installation in its own folder, with made-up data in every table. */
async function old(operator: Operator, compose: string, env: string, edit: (text: string) => string, databases: Record<string, { service: string; url: (host: string) => string; rows: Rows }>, app: string) {
  nothingLeft();
  mkdirSync(operator.path("lynxprompt"));
  const response = await fetch(`https://raw.githubusercontent.com/GeiserX/LynxPrompt/v${OLD}/${compose}`);
  expect(response.status).toBe(200);
  operator.write(`lynxprompt/${compose}`, edit(await response.text()));
  operator.write("lynxprompt/.env", `NEXTAUTH_SECRET=${made()}\n${env}`);
  const run4 = (command: string) => operator.do(`docker compose -f "${operator.home}/lynxprompt/${compose}" ${command}`).trim();
  run4("up -d --wait");
  await until("4.x answers", async () => (await health()) === 200);
  const host = (service: string) => run("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", run4(`ps -q ${service}`)).trim();
  const urls = Object.fromEntries(Object.entries(databases).map(([name, { service, url }]) => [name, () => url(host(service))]));
  for (const [name, { rows }] of Object.entries(databases)) await using(urls[name](), (db) => fill(db, rows, true));
  run4(`cp ${uploads()}/. ${app}:/data/uploads`);
  return { run4, urls };
}

const throwAway = (operator: Operator, compose: string) => {
  operator.cwd = operator.home;
  operator.try("docker compose -f lynxprompt5/compose.yml -f lynxprompt5/compose.upgrade.yml --profile instance down --volumes --remove-orphans");
  operator.try(`docker compose -f lynxprompt/${compose} down --volumes`);
};
describe.runIf(process.env.IMAGE)(`the upgrade from ${OLD}, with one project name for both`, () => {
  const compose = "docker-compose.selfhost.yml";
  // It wins over the name in the compose file, so both installations are one project
  const operator = new Operator({ COMPOSE_PROJECT_NAME: "lynxprompt5" });
  let installed: Awaited<ReturnType<typeof old>>;
  let before: Rows;
  let files: string[];
  let load: string;
  let discard: string;
  const volumes = () => run("docker", "volume", "ls", "-q", "--filter", "name=lynxprompt5-").trim().split("\n").filter(Boolean).sort();
  const everyVolume = () => run("docker", "volume", "ls", "-q").split("\n");
  /** The image declares a volume that the service `old-copy` does not name, so Docker makes one without a name. */
  const namelessVolume = () => operator.do(`docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}' "$(docker compose -f compose.yml -f compose.upgrade.yml --profile instance ps -aq old-copy)"`).trim();
  const oldFiles = () => ["lynxprompt5_pgdata", "lynxprompt5_uploads"].map(fingerprint);

  beforeAll(async () => {
    installed = await old(operator, compose, `DB_PASSWORD=${PASSWORD}\nENABLE_BLOG=true\nENABLE_SUPPORT_FORUM=true\n`, (text) => text.replace(/(drumsergio\/lynxprompt:)\S+/, `$1${OLD}`), {
      users: { service: "postgres", url: (host) => login("lynxprompt", PASSWORD, `${host}:5432/lynxprompt_users`), rows: users },
      blog: { service: "postgres", url: (host) => login("lynxprompt", PASSWORD, `${host}:5432/lynxprompt_blog`), rows: FULL_BLOG },
      support: { service: "postgres", url: (host) => login("lynxprompt", PASSWORD, `${host}:5432/lynxprompt_support`), rows: FULL_SUPPORT },
    }, "lynxprompt");
    before = (await rawRows(installed.urls.users())).rows;
    [load, discard] = guide.take("3. Import and compare", 2);
  });
  afterAll(() => throwAway(operator, compose));

  it("copies 4.x without a change to it", () => {
    operator.do(...guide.take("1. Prepare the new folder", 2));
    decide(operator);
    for (const name of ["IMPORT_BLOG_URL", "IMPORT_SUPPORT_URL"]) operator.set(name, null);
    const [copy, ...more] = guide.take("2. Freeze 4.x and copy it", 4);
    // Under another project name nothing runs, and nothing is noted
    expect(operator.try(`COMPOSE_PROJECT_NAME=other\n${copy}\n`).status).not.toBe(0);
    expect(operator.get("IMPORT_CUTOVER_AT")).toBeUndefined();
    // A second copy takes the place of the first
    operator.do(copy, copy, ...more);
    modes(operator);
    expect(operator.do("(cd copy/uploads && find . -type f)").trim().split("\n").sort()).toEqual(Object.keys(UPLOADS).map((path) => `./${path}`).sort());
    files = oldFiles();
  });

  it("stops at a copy that is not whole, and at people who could not sign in", async () => {
    const whole = readFileSync(operator.path("copy/users.dump"));
    operator.do("head -c 5000 copy/users.dump > copy/cut && mv copy/cut copy/users.dump");
    expect(operator.try(load).status).not.toBe(0);
    const log = operator.do("docker compose -f compose.yml -f compose.upgrade.yml logs old-copy");
    expect(log).toContain("copy/users.dump is not a complete dump. Make it again.");
    expect(log).not.toContain("could not be loaded");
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

  it("throws away an import that did not finish, and no other", () => {
    const all = volumes();
    expect(all).toEqual(expect.arrayContaining(["lynxprompt5-export", "lynxprompt5-old", "lynxprompt5-pgdata"]));
    const nameless = namelessVolume();
    expect(everyVolume()).toContain(nameless);
    expect(operator.try(discard).status).not.toBe(0);
    expect(volumes()).toEqual(all);
    expect(everyVolume()).not.toContain(nameless);
    const ready5 = (value: string) => `docker compose up -d --wait postgres && docker compose exec -T postgres psql -U lynxprompt -c 'UPDATE "Instance" SET "readyAt" = ${value}'`;
    const both = "docker compose -f compose.yml -f compose.upgrade.yml";
    // Somebody starts the import again after the block has looked, and it finishes
    operator.do(ready5("NULL"));
    const late = operator.try(`docker() { command docker "$@"; local ended=$?; case "$*" in *'count("readyAt")'*) (${both.replace("docker", "command docker")} up -d --wait old-postgres; ${ready5("now()").replaceAll("docker compose", "command docker compose")}) >&2 ;; esac; return $ended; }\n${discard}`);
    expect(late).toMatchObject({ status: 1, err: expect.stringContaining("volume is in use") });
    expect(volumes()).toContain("lynxprompt5-pgdata");
    expect(operator.do(`docker compose up -d --wait postgres && docker compose exec -T postgres psql -U lynxprompt -tAc 'SELECT count("readyAt") FROM "Instance"'`)).toBe("1\n");
    // An import that still runs ends before the block looks
    operator.do(ready5("NULL"), `${both} run --rm -d --no-deps --entrypoint sleep instance 600`);
    const seen = operator.do(`docker() { case "$*" in *'count("readyAt")'*) command docker ps --quiet --filter label=com.docker.compose.service=instance | sed 's/^/still there: /' >&2 ;; esac; command docker "$@"; }\n{ ${discard.trim()}; } 2>&1`);
    expect(seen).not.toContain("still there");
    expect(volumes()).toEqual([]);
    expect(oldFiles()).toEqual(files);
    expect(ready(operator.do(load)).ready).toBe(true);
  });

  it("opens with the people, their items and their tokens", async () => {
    const [open] = guide.take("4. Open version 5", 1);
    expect(operator.try(open).status).not.toBe(0); // nobody could sign in
    expect(await health()).toBe(0);
    operator.set("SMTP_HOST", "mailpit");
    operator.set("SMTP_PORT", "1025");
    operator.do(open, "curl -fsSL -o compose.trial.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.mailpit.yml && docker compose -f compose.yml -f compose.trial.yml up -d --wait");
    const me = await signIn("one@example.com");
    expect((await ask(me, "GET", "/me")).body.account).toMatchObject({ id: u1, email: "one@example.com" });
    for (const as of [me, { bearer: TOKEN }]) expect(Object.values(await texts(as, `/items/${tpl(1)}/archive`))).toEqual(["Same\n"]);
    expect(Object.values(await texts(me, `/items/${tpl(9)}/archive`))).toEqual(["New text\n"]);
    expect((await ask(me, "GET", `/items/${tpl(10)}`)).error).toBe("not_found"); // of somebody else
    const link = await fetch(`${SERVER}/blueprints/${tpl(1)}`, { headers: { cookie: `next-auth.session-token=${me.cookie}` }, redirect: "manual" });
    expect([link.status, link.headers.get("location")]).toEqual([307, expect.stringContaining(tpl(1))]);
  });

  it("hands out the exports, and takes the copies away", () => {
    const nameless = namelessVolume();
    expect(everyVolume()).toContain(nameless);
    operator.do(...guide.take("5. Save the exports and clean up", 1), "mkdir exports && tar -xf exports.tar -C exports");
    const zip = (name: string) => openZip(readFileSync(operator.path("exports/4.x", name)), Infinity);
    expect(operator.do("ls exports/4.x/owners").split("\n")).toEqual(expect.arrayContaining([`${u1}.zip`, `${u3}.zip`]));
    expect(zip(`owners/${u1}.zip`).length).toBeGreaterThan(1);
    const face = zip("operator.zip").find((e) => e.name?.endsWith(`avatars/${u1}/face.png`));
    expect(face?.unpack(1000)).toEqual(UPLOADS[`avatars/${u1}/face.png`]);
    expect(Object.keys(JSON.parse(operator.read("exports/4.x/ids.json")))).toContain("sign_in_lost");
    expect(volumes()).toEqual(["lynxprompt5-pgdata", "lynxprompt5-tmp"]);
    expect(everyVolume()).not.toContain(nameless);
  });

  it("goes back to 4.x, where nothing has changed", async () => {
    expect(oldFiles()).toEqual(files);
    operator.do(guide.take("Go back to 4.x", 2)[0]);
    await until("4.x answers", async () => (await health()) === 200);
    expect((await (await fetch(`${SERVER}/api/health`)).json()).version).toBe(OLD);
    expect((await rawRows(installed.urls.users())).rows).toEqual(before);
  });
});

describe.runIf(process.env.IMAGE)(`the upgrade from ${OLD} with four PostgreSQL containers`, () => {
  const compose = "docker-compose.yml";
  const operator = new Operator();
  let installed: Awaited<ReturnType<typeof old>>;
  /** Runs SQL in a database of 4.x. A dump leaves out what belongs to an extension, so the server of the import does not know it. */
  const sql4 = (name: string, ...sql: string[]) => installed.run4(`exec -T postgres-${name} psql -v ON_ERROR_STOP=1 -U lynxprompt_${name} -d lynxprompt_${name} ${sql.map((s) => `-c '${s}'`).join(" ")}`);
  const database = (name: string, rows: Rows) => ({ service: `postgres-${name}`, url: (host: string) => login(`lynxprompt_${name}`, PASSWORD, `${host}:5432/lynxprompt_${name}`), rows });

  beforeAll(async () => {
    const passwords = ["APP", "USERS", "BLOG", "SUPPORT"].map((name) => `POSTGRES_${name}_PASSWORD=${PASSWORD}\n`).join("");
    installed = await old(operator, compose, `${passwords}ENABLE_BLOG=true\nENABLE_SUPPORT_FORUM=true\n`, (text) => text.replace(/build:\n\s+context: \.\n\s+dockerfile: Dockerfile\n/, `image: drumsergio/lynxprompt:${OLD}\n`), {
      users: database("users", users), app: database("app", FULL_APP), blog: database("blog", FULL_BLOG), support: database("support", FULL_SUPPORT),
    }, "app");
  });
  afterAll(() => throwAway(operator, compose));

  it("brings all four over, once", () => {
    const [folder, files] = guide.take("1. Prepare the new folder", 2);
    operator.do(folder);
    // The database of an earlier try has a password that no new .env knows
    operator.do("docker volume create lynxprompt5-pgdata");
    expect(operator.try(files)).toMatchObject({ status: 1, out: "lynxprompt5-pgdata\n" });
    expect(operator.do("ls -A")).toBe("");
    operator.do("docker volume rm lynxprompt5-pgdata", files);
    decide(operator);
    for (const name of ["IMPORT_BLOG_URL", "IMPORT_SUPPORT_URL"]) operator.set(name, null);
    operator.set("IMPORT_ACCEPT_LOST", "1");
    // A server that keeps its tables in a way of its own, such as Percona with pg_tde
    sql4("users", "CREATE ACCESS METHOD sealed TYPE TABLE HANDLER heap_tableam_handler", "ALTER EXTENSION plpgsql ADD ACCESS METHOD sealed", `ALTER TABLE "User" SET ACCESS METHOD sealed`);
    sql4("blog", "CREATE FUNCTION own() RETURNS int LANGUAGE sql AS $$SELECT 1$$", "ALTER EXTENSION plpgsql ADD FUNCTION own()", "CREATE TABLE needs_own (id int DEFAULT own())");
    const [define, copy] = guide.take("Other 4.x setups", 2);
    const [load] = guide.take("3. Import and compare", 2);
    operator.do(define, copy);
    // A whole dump that does not fit this server is not called broken
    expect(operator.try(load).status).not.toBe(0);
    const log = operator.do("docker compose -f compose.yml -f compose.upgrade.yml logs old-copy");
    expect(log).toContain("function public.own() does not exist");
    expect(log).toContain("copy/blog.dump is complete, but it could not be loaded.");
    expect(log).not.toContain("is not a complete dump");
    sql4("blog", "DROP TABLE needs_own");
    operator.do(copy, guide.take("2. Freeze 4.x and copy it", 4)[3]);
    modes(operator);
    const { ready: done, report } = ready(operator.do(load));
    expect(done).toBe(true);
    expect(report.rows).toMatchObject({ User: 5, BlogPost: 2, SupportPost: 1, SupportComment: 2 });
    // A second import into the same database is refused
    expect(operator.try(load).status).toBe(1);
  });

  it("goes back with the same commands, and throws version 5 away", async () => {
    const [back, away] = guide.take("Go back to 4.x", 2);
    operator.do(back);
    await until("4.x answers", async () => (await health()) === 200);
    operator.do(away);
    nothingLeft();
    expect(await health()).toBe(200);
    expect((await (await fetch(`${SERVER}/api/health`)).json()).version).toBe(OLD);
  });

  it("has run every command of the guide, together with the one before", () => {
    expect(guide.left).toEqual([]);
  });
});

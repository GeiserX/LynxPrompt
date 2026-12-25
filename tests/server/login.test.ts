// @vitest-environment node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect } from "@/server/import/source";
import type { Login } from "@/server/login";
import { migrate } from "@/server/migrate";
import { makeRuntime } from "@/server/runtime";
import { base, database, dropDatabases, logins, migrated, serverOf, urlOf, withClient, withSchema } from "./databases";
import { call, endWorld, env, item, person, world } from "./world";
import type { Runtime } from "@/server/runtime";

vi.setConfig({ testTimeout: 60_000 });

const NO = "42501";
const code = (work: Promise<unknown>) => work.then(() => "done", (error) => error.code ?? error);
const tableNames = `"User", "Account", "Session", "VerificationToken", "CliSession", "ApiToken", "Collection", "Item", "Version"`;

/** What the login of the server may not do. Each one goes through for the owner of the database. */
const REFUSED = {
  "make a table": `CREATE TABLE "Mine" (id int)`,
  "make a schema": `CREATE SCHEMA mine`,
  "change a table": `ALTER TABLE "User" ADD COLUMN mine int`,
  "drop a table": `DROP TABLE "Version"`,
  "empty a table at once": `TRUNCATE "Session"`,
  "run a program": `COPY (SELECT 1) TO PROGRAM 'true'`,
  "read a file of the database server": `SELECT pg_read_file('PG_VERSION')`,
  "make a login": `CREATE ROLE mine_${process.pid}`,
  "add a migration": `INSERT INTO "_prisma_migrations" (id, checksum, migration_name) VALUES ('x', 'x', 'x')`,
  "change a migration": `UPDATE "_prisma_migrations" SET checksum = 'x'`,
  "remove a migration": `DELETE FROM "_prisma_migrations"`,
  "open an import that did not finish": `UPDATE "Instance" SET "readyAt" = now()`,
  "change the test value of the key": `UPDATE "Instance" SET "keyCheck" = ''`,
  "remove the instance": `DELETE FROM "Instance"`,
  "add an instance": `INSERT INTO "Instance" SELECT * FROM "Instance"`,
};

/** Tries all of it in a transaction that ends without a change, and gives the answers. */
async function attempts(db: pg.Client): Promise<Record<string, string>> {
  const said: Record<string, string> = {};
  for (const [what, sql] of Object.entries(REFUSED)) {
    await db.query("BEGIN");
    said[what] = await code(db.query(sql));
    await db.query("ROLLBACK");
  }
  return said;
}
const all = (answer: unknown) => Object.fromEntries(Object.keys(REFUSED).map((what) => [what, answer]));

describe.runIf(base)("the login of the server", () => {
  let rt: Runtime;
  beforeAll(async () => void (rt = await world("login")), 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);
  const give = (address: string, login: Login = serverOf(address).login) => withClient(address, (db) => migrate(db, "public", login));

  it("serves with it: the requests, and the change of a setting", async () => {
    expect((await rt.pool.query("SELECT current_user AS name")).rows[0].name).toBe(serverOf(urlOf("login")).login.name);
    const who = await person(rt, { role: "admin" });
    await item(who.session, who.personal);
    for (const signupOpen of [false, true]) expect((await call(who.session, "PATCH", "/admin/settings", { json: { signupOpen } })).body.signupOpen).toBe(signupOpen);
  });

  it("is refused everything but rows", async () => {
    await withClient(serverOf(urlOf("login")).url, async (db) => expect(await attempts(db)).toEqual(all(NO)));
  });

  it("the owner may all of that, so the test above can fail", async () => {
    await withClient(urlOf("login"), async (db) => expect(Object.values(await attempts(db))).not.toContain(NO));
  });

  it("is not the owner: the server does not start with that one", async () => {
    const DATA_ENCRYPTION_KEY = rt.keys.current.toString("hex");
    await expect(makeRuntime(env(urlOf("login"), { DATA_ENCRYPTION_KEY }))).rejects.toMatchObject({ code: "server_login", message: expect.stringMatching(/may do more than read and write rows.*DATABASE_OWNER_URL/) });
    await (await makeRuntime(env(serverOf(urlOf("login")).url, { DATA_ENCRYPTION_KEY }))).pool.end();
  });

  it("stays as it is over a second migrate, and takes a new password with it", async () => {
    const url = await database("password");
    const { login, url: server } = serverOf(url);
    const enter = (password: string) => {
      const address = new URL(server);
      address.password = encodeURIComponent(password);
      return code(withClient(address.toString(), async () => {}));
    };
    for (const password of [login.password, login.password, "another\\one'", "Pä\u00a0ssword"]) {
      await give(url, { ...login, password });
      expect(await enter(password)).toBe("done");
      await withClient(url, async (db) => {
        await db.query("SET ROLE " + pg.escapeIdentifier(login.name));
        expect(await attempts(db)).toEqual(all(NO));
      });
    }
    expect(await enter(login.password)).toBe("28P01");
  });

  it("loses what somebody gave it beside its rights", async () => {
    const url = await database("more");
    await give(url);
    const name = pg.escapeIdentifier(serverOf(url).login.name);
    await withClient(url, (db) => db.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO ${name}; GRANT CREATE ON SCHEMA public TO PUBLIC, ${name}`));
    await withClient(serverOf(url).url, async (db) => expect(Object.values(await attempts(db))).toContain("done"));
    await give(url);
    await withClient(serverOf(url).url, async (db) => expect(await attempts(db)).toEqual(all(NO)));
  });

  it("comes back with migrate when a dump brought the tables only", async () => {
    // What pg_restore --no-acl leaves: the tables of the owner, and no right for anybody else
    const url = await migrated("restored");
    await withClient(base!, (db) => db.query(`CREATE ROLE ${pg.escapeIdentifier(serverOf(url).login.name)} LOGIN PASSWORD ${pg.escapeLiteral(serverOf(url).login.password)}`));
    await expect(makeRuntime(env(serverOf(url).url))).rejects.toMatchObject({ code: "server_login", message: expect.stringMatching(/After an update, a restore or a new password run `migrate`/) });
    await give(url);
    await expect(makeRuntime(env(serverOf(url).url))).rejects.toMatchObject({ code: "not_started" });
  });

  it("is missing before the first command, and the server says which one helps", async () => {
    await expect(makeRuntime(env(serverOf(await database("nobody")).url))).rejects.toMatchObject({ code: "server_login", message: expect.stringMatching(/fresh.*import.*migrate/) });
  });

  it("works in the schema that the address names", async () => {
    const url = withSchema(await database("place"), "Lynx 5");
    const db = await connect(url);
    await migrate(db, "Lynx 5", serverOf(url).login).finally(() => db.end());
    await expect(makeRuntime(env(serverOf(url).url))).rejects.toMatchObject({ code: "not_started" });
  });

  describe("for a PostgreSQL of the operator", () => {
    /** An owner that is no superuser, with its own database. */
    async function owned(label: string, more = ""): Promise<string> {
      const url = new URL(await database(label));
      const owner = `${url.pathname.slice(1)}_owner`;
      await withClient(url.toString(), (db) => db.query(`CREATE ROLE "${owner}" LOGIN PASSWORD 'made-up' ${more}; ALTER DATABASE "${url.pathname.slice(1)}" OWNER TO "${owner}"`));
      owners.push(owner);
      [url.username, url.password] = [owner, "made-up"];
      return url.toString();
    }
    const owners: string[] = [];
    afterAll(async () => {
      await dropDatabases();
      await withClient(base!, async (db) => { for (const owner of owners) await db.query(`DROP ROLE "${owner}"`); });
    });

    it("an owner that may make roles makes it", async () => {
      const url = await owned("makes", "CREATEROLE");
      await give(url);
      await give(url);
      await withClient(serverOf(url).url, async (db) => expect(await attempts(db)).toEqual(all(NO)));
    });

    it("an owner that may not takes the one that somebody made by hand, and leaves its password", async () => {
      const url = await owned("byhand");
      const { login, url: server } = serverOf(url);
      expect(await give(url).catch((e) => e)).toMatchObject({ code: "server_login", message: expect.stringMatching(/by hand.*Nothing was changed/) });
      expect((await withClient(url, (db) => db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'"))).rowCount).toBe(0);
      await withClient(base!, (db) => db.query(`CREATE ROLE "${login.name}" LOGIN PASSWORD ${pg.escapeLiteral(login.password)}`));
      await give(url, { ...login, password: "another" });
      await withClient(server, async (db) => expect(await attempts(db)).toEqual(all(NO)));
    });

    it.each([
      ["is a superuser", (name: string) => `ALTER ROLE ${name} SUPERUSER`],
      ["may make roles", (name: string) => `ALTER ROLE ${name} CREATEROLE`],
      ["may run programs", (name: string) => `GRANT pg_execute_server_program TO ${name}`],
      ["may write every table", (name: string) => `GRANT pg_write_all_data TO ${name}`],
      ["belongs to the owner", (name: string) => `GRANT postgres TO ${name}`],
    ])("refuses a login that %s, and changes nothing", async (what, sql) => {
      const url = await database(`strong_${what.replaceAll(" ", "")}`);
      const { login } = serverOf(url);
      const name = pg.escapeIdentifier(login.name);
      await withClient(url, (db) => db.query(`CREATE ROLE ${name} LOGIN PASSWORD 'as-it-was'; ${sql(name)}`));
      expect(await give(url).catch((e) => e)).toMatchObject({ code: "server_login", message: expect.stringMatching(/Nothing was changed/) });
      const as = new URL(url);
      [as.username, as.password] = [login.name, "as-it-was"];
      expect((await withClient(as.toString(), (db) => db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'"))).rowCount).toBe(0);
    });

    it("refuses one login for both", async () => {
      const url = await database("same");
      expect(await give(url, { name: new URL(url).username, password: "" }).catch((e) => e)).toMatchObject({ code: "server_login" });
    });

    it("says so when the login of the commands does not own the tables", async () => {
      const url = await owned("foreign", "CREATEROLE");
      const mine = urlOf("foreign");
      await withClient(mine, (db) => migrate(db, "public", serverOf(mine).login));
      expect(await give(url).catch((e) => e)).toMatchObject({ message: expect.stringMatching(/DATABASE_OWNER_URL does not own.*Nothing was changed/) });
    });
  });

  describe("as a command", () => {
    const command = (settings: Record<string, string>) =>
      spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", "migrate"], { encoding: "utf8", env: { PATH: process.env.PATH, ...settings } as unknown as NodeJS.ProcessEnv });

    it("takes the password from DB_PASSWORD when the address has none, and prints neither", async () => {
      const both = logins(await database("env"));
      const { login, url } = serverOf(both.DATABASE_OWNER_URL);
      const bare = new URL(url);
      bare.password = "";
      const { status, stdout, stderr } = command({ ...both, DATABASE_URL: bare.toString(), DB_PASSWORD: login.password });
      expect([status, stderr]).toEqual([0, ""]);
      expect(stdout).not.toContain(login.password);
      expect(await code(withClient(url, async () => {}))).toBe("done");
    });

    it("names the address that is missing or wrong", async () => {
      const both = logins(await database("names"));
      const wrong = new URL(both.DATABASE_OWNER_URL);
      wrong.password = "wrong";
      for (const [settings, said] of [
        [{ DATABASE_URL: both.DATABASE_URL }, /^DATABASE_OWNER_URL has to be/], [{ DATABASE_OWNER_URL: both.DATABASE_OWNER_URL }, /^DATABASE_URL has to be/],
        [{ ...both, DATABASE_OWNER_URL: wrong.toString() }, /^The database does not take the login in DATABASE_OWNER_URL$/m],
      ] as const) expect(command(settings as Record<string, string>)).toMatchObject({ status: 1, stderr: expect.stringMatching(said) });
    });
  });
});

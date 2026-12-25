// @vitest-environment node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect } from "@/server/import/source";
import { checkServerLogin, letServerIn, type Login } from "@/server/login";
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
    for (const password of [login.password, login.password, "another\\one'", " !~ "]) {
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

  it("may connect also where not everyone may", async () => {
    const url = await database("closed");
    await withClient(url, (db) => db.query(`REVOKE CONNECT ON DATABASE "${new URL(url).pathname.slice(1)}" FROM PUBLIC`));
    await give(url);
    expect(await code(withClient(serverOf(url).url, checkServerLogin))).toBe("done");
  });

  describe("that serves two databases", () => {
    /** The address of a database with the login of another one. */
    const at = (address: string, login: Login) => Object.assign(new URL(address), { username: login.name, password: encodeURIComponent(login.password) }).toString();
    const enter = (address: string, login: Login) => code(withClient(at(address, login), checkServerLogin));

    it("works in both with one password, as after a restore into a second one", async () => {
      const [one, two] = [await database("first"), await database("second")];
      const { login } = serverOf(one);
      await give(one);
      // Also while the second one lets nobody in
      await withClient(two, (db) => db.query(`REVOKE CONNECT ON DATABASE "${new URL(two).pathname.slice(1)}" FROM PUBLIC`));
      for (let i = 0; i < 2; i++) await give(two, login);
      expect([await enter(one, login), await enter(two, login)]).toEqual(["done", "done"]);
    });

    it("keeps its password when a command for the second one brings another, and that database stays as it was", async () => {
      const [one, two] = [await database("mine"), await database("theirs")];
      const { login } = serverOf(one);
      await give(one);
      expect(await give(two, { ...login, password: "another" }).catch((e) => e)).toMatchObject({ code: "server_login", message: expect.stringMatching(/also serves another database.*name another login.*Nothing was changed/) });
      expect((await withClient(two, (db) => db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'"))).rowCount).toBe(0);
      expect([await enter(one, login), await enter(one, { ...login, password: "another" })]).toEqual(["done", "28P01"]);
    });
  });

  it("has one password after two commands that change it at the same moment for two databases", async () => {
    const [one, two] = [await database("fast"), await database("slow")];
    const { login } = serverOf(one);
    // Both databases have their tables, and the login has no right in either
    for (const url of [one, two]) await give(url);
    const other = { name: `${login.name}_both`, password: randomUUID() };
    await withClient(one, (first) => withClient(two, async (second) => {
      await first.query(`CREATE ROLE "${other.name}" LOGIN`);
      try {
        await first.query("BEGIN");
        await letServerIn(first, other);
        await second.query("BEGIN");
        // The first one ends in the moment before the second one changes the login
        const late = { host: second.host, port: second.port, database: second.database, ssl: second.ssl, query: async (sql: string, values?: unknown[]) => {
          if (sql.startsWith("ALTER ROLE")) await first.query("COMMIT");
          return second.query(sql, values);
        } } as unknown as pg.Client;
        expect(await letServerIn(late, { ...other, password: randomUUID() }).catch((e) => e)).toMatchObject({ code: "server_login", message: expect.stringMatching(/also serves another database/) });
        const as = Object.assign(new URL(one), { username: other.name, password: other.password }).toString();
        expect(await code(withClient(as, checkServerLogin))).toBe("done");
      } finally {
        await second.query("ROLLBACK");
        await first.query(`DROP OWNED BY "${other.name}"; DROP ROLE "${other.name}"`);
      }
    }));
  });

  it("tries a password over TLS when the owner is connected over it", async () => {
    const [one, two] = [await database("open"), await database("sealed")];
    await give(one);
    await give(two);
    const asked: number[] = [];
    // Says no to TLS, as a PostgreSQL without it does
    const listener = createServer((socket) => socket.once("data", (data) => {
      asked.push(data.readInt32BE(4));
      socket.end("N");
    })).listen(0, "127.0.0.1");
    await once(listener, "listening");
    try {
      await withClient(two, async (db) => {
        await db.query("BEGIN");
        const owner = { host: "127.0.0.1", port: (listener.address() as AddressInfo).port, database: db.database, ssl: { rejectUnauthorized: false }, query: db.query.bind(db) } as unknown as pg.Client;
        await expect(letServerIn(owner, serverOf(one).login)).rejects.toThrow("The server does not support SSL connections");
        await db.query("ROLLBACK");
      });
      const REQUEST_FOR_TLS = 80877103;
      expect(asked).toEqual([REQUEST_FOR_TLS]);
    } finally {
      listener.close();
    }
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

  describe("with more than its rights", () => {
    const [group, me] = [`group_${process.pid}`, () => pg.escapeIdentifier(serverOf(urlOf("login")).login.name)];
    /** Gives the login something in a transaction that ends without a change, and asks the start of the server and then `migrate`. */
    const ask = (sql: string) =>
      withClient(urlOf("login"), async (db) => {
        const name = me();
        await db.query("BEGIN");
        await db.query(sql.replaceAll("ME", name).replaceAll("GROUP", group));
        await db.query(`SET LOCAL ROLE ${name}`);
        const start = await code(checkServerLogin(db));
        await db.query("RESET ROLE");
        const command = await code(letServerIn(db, { name: serverOf(urlOf("login")).login.name, password: "" }));
        await db.query("ROLLBACK");
        return { start, command };
      });

    it("accepts the login as it is, so the tests below can fail", async () => {
      expect(await ask("SELECT 1")).toEqual({ start: "done", command: "done" });
    });

    it.each([
      ["is a superuser", "ALTER ROLE ME SUPERUSER"],
      ["makes roles", "ALTER ROLE ME CREATEROLE"],
      ["makes databases", "ALTER ROLE ME CREATEDB"],
      ["copies the whole server", "ALTER ROLE ME REPLICATION"],
      ["passes by row policies", "ALTER ROLE ME BYPASSRLS"],
      ["belongs to a superuser who is not the owner", "CREATE ROLE GROUP SUPERUSER; GRANT GROUP TO ME"],
      ["belongs to a role and does not inherit its rights", 'CREATE ROLE GROUP; GRANT ALL ON "_prisma_migrations" TO GROUP; ALTER ROLE ME NOINHERIT; GRANT GROUP TO ME'],
      ["may only take on a role", "CREATE ROLE GROUP; GRANT CREATE ON SCHEMA public TO GROUP; GRANT GROUP TO ME WITH INHERIT FALSE, SET TRUE"],
      ["writes through a group", 'CREATE ROLE GROUP; GRANT INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER ON "Instance", "User" TO GROUP; GRANT GROUP TO ME'],
      ["belongs to another login", "CREATE ROLE GROUP LOGIN; GRANT GROUP TO ME"],
      ["reads all data", "GRANT pg_read_all_data TO ME"],
      ["writes all data", "GRANT pg_write_all_data TO ME"],
      ["owns a table", "CREATE TABLE theirs (id int); ALTER TABLE theirs OWNER TO ME; REVOKE ALL ON theirs FROM ME"],
      ["runs a function that is not for everyone", "GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_file(text) TO ME"],
      ["runs a function that is not for everyone, as everyone", "GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_file(text) TO PUBLIC"],
      ["fills a tablespace", "GRANT CREATE ON TABLESPACE pg_default TO ME"],
      ["changes a setting of the whole PostgreSQL", "GRANT ALTER SYSTEM ON parameter log_statement TO ME"],
      ["uses a language", "GRANT USAGE ON LANGUAGE plpgsql TO ME"],
      ["reads a large object", "SELECT lo_create(5055); GRANT SELECT ON LARGE OBJECT 5055 TO ME"],
      ["owns the schema", "ALTER SCHEMA public OWNER TO ME; REVOKE CREATE ON SCHEMA public FROM ME"],
      ["makes schemas", `DO $$ BEGIN EXECUTE format('GRANT CREATE ON DATABASE %I TO ME', current_database()); END $$`],
      ["makes tables in another schema", "CREATE SCHEMA other; GRANT USAGE, CREATE ON SCHEMA other TO ME"],
      ["makes tables in another schema, as everyone", "CREATE SCHEMA other; GRANT CREATE ON SCHEMA other TO PUBLIC"],
      ["writes a table of somebody else", "CREATE TABLE not_ours (id int); GRANT INSERT ON not_ours TO ME"],
      ["writes a table of somebody else, as everyone", "CREATE TABLE not_ours (id int); GRANT INSERT ON not_ours TO PUBLIC"],
      ["writes a table in another schema, as everyone", "CREATE SCHEMA other; GRANT USAGE ON SCHEMA other TO PUBLIC; CREATE TABLE other.not_ours (id int); GRANT DELETE ON other.not_ours TO PUBLIC"],
    ])("is refused by the server and by migrate when it %s", async (_, sql) => {
      expect(await ask(sql)).toEqual({ start: "server_login", command: "server_login" });
    });

    it("may make temporary tables, which end with its connection", async () => {
      expect(await ask("CREATE TEMP TABLE for_now (id int)")).toEqual({ start: "done", command: "done" });
    });

    it.each([
      ["makes tables", "GRANT CREATE ON SCHEMA public TO ME"],
      ["adds an instance", 'GRANT INSERT ON "Instance" TO ME'],
      ["removes the instance", 'GRANT DELETE ON "Instance" TO ME'],
      ["opens an instance", 'GRANT UPDATE ("readyAt") ON "Instance" TO ME'],
      ["changes every column of the instance", 'GRANT UPDATE ON "Instance" TO ME'],
      ["empties a table at once", 'GRANT TRUNCATE ON "User" TO ME'],
      ["puts a trigger on a table", 'GRANT TRIGGER ON "User" TO ME'],
      ["points at a table", 'GRANT REFERENCES ON "User" TO ME'],
      ["points at a column", 'GRANT REFERENCES ("id") ON "User" TO ME'],
      ["puts a trigger on the migrations", 'GRANT TRIGGER ON "_prisma_migrations" TO ME'],
      ["changes a migration", 'GRANT UPDATE ("checksum") ON "_prisma_migrations" TO ME'],
      ["hands its rights on", 'GRANT SELECT ON "User" TO ME WITH GRANT OPTION'],
      ["adds an instance, as everyone", 'GRANT INSERT ON "Instance" TO PUBLIC'],
      ["empties a table at once, as everyone", 'GRANT TRUNCATE ON "User" TO PUBLIC'],
      ["makes tables, as everyone", "GRANT CREATE ON SCHEMA public TO PUBLIC"],
    ])("is refused by the server when it %s, and migrate takes that back", async (_, sql) => {
      expect(await ask(sql)).toEqual({ start: "server_login", command: "done" });
    });

    it("may run what everyone may", async () => {
      expect(await ask("CREATE FUNCTION theirs() RETURNS int LANGUAGE sql AS 'SELECT 1'; GRANT EXECUTE ON FUNCTION theirs(), pg_catalog.abs(int) TO PUBLIC")).toEqual({ start: "done", command: "done" });
    });

    it("may read what somebody else shows to everyone", async () => {
      expect(await ask("CREATE TABLE not_ours (id int); GRANT SELECT ON not_ours TO PUBLIC")).toEqual({ start: "done", command: "done" });
    });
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

    it("an owner that may not takes the one that somebody made by hand, and stops when its password is another one", async () => {
      const url = await owned("byhand");
      const { login, url: server } = serverOf(url);
      expect(await give(url).catch((e) => e)).toMatchObject({ code: "server_login", message: expect.stringMatching(/by hand.*Nothing was changed/) });
      expect((await withClient(url, (db) => db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'"))).rowCount).toBe(0);
      await withClient(base!, (db) => db.query(`CREATE ROLE "${login.name}" LOGIN PASSWORD ${pg.escapeLiteral(login.password)}`));
      expect(await give(url, { ...login, password: "another" }).catch((e) => e)).toMatchObject({ code: "server_login", message: expect.stringMatching(/DATABASE_OWNER_URL may not change it.*ALTER ROLE.*Nothing was changed/) });
      expect((await withClient(url, (db) => db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'"))).rowCount).toBe(0);
      for (let i = 0; i < 2; i++) await give(url);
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

    it("leaves the tables of somebody else in the schema alone", async () => {
      const url = await owned("shared", "CREATEROLE");
      await withClient(urlOf("shared"), (db) => db.query("CREATE SCHEMA other"));
      await give(url);
      await withClient(urlOf("shared"), (db) => db.query("CREATE TABLE not_ours (id int); CREATE VIEW seen_by_all AS SELECT 1 AS one; GRANT SELECT ON seen_by_all TO PUBLIC"));
      expect(await code(withClient(url, (db) => db.query("SELECT 1 FROM not_ours")))).toBe(NO);
      expect(await give(url)).toEqual([]);
      await withClient(serverOf(url).url, checkServerLogin);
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

    it.each(["Pässword", "pass\u00adword", "pass\tword", "\u007f"])("takes no password with other signs than those of ASCII, before it changes anything: %j", async (password) => {
      const url = await database("signs");
      const bare = new URL(serverOf(url).url);
      bare.password = "";
      for (const settings of [{ DATABASE_URL: Object.assign(new URL(bare), { password: encodeURIComponent(password) }).toString() }, { DATABASE_URL: bare.toString(), DB_PASSWORD: password }]) {
        const { status, stderr } = command({ DATABASE_OWNER_URL: url, ...(settings as Record<string, string>) });
        expect([status, stderr]).toEqual([1, expect.stringMatching(/^The password in DATABASE_URL or DB_PASSWORD .*openssl rand -hex 32\n$/)]);
        expect(stderr).not.toContain(password);
      }
      const { rows } = await withClient(url, (db) => db.query("SELECT (SELECT count(*) FROM pg_tables WHERE schemaname = 'public')::int AS tables, (SELECT count(*) FROM pg_roles WHERE rolname = $1)::int AS logins", [serverOf(url).login.name]));
      expect(rows).toEqual([{ tables: 0, logins: 0 }]);
    });

    it("names the address that is missing or wrong", async () => {
      const both = logins(await database("names"));
      const wrong = new URL(both.DATABASE_OWNER_URL);
      wrong.password = "wrong";
      for (const [settings, said] of [
        [{ DATABASE_URL: both.DATABASE_URL }, /^DATABASE_OWNER_URL has to be/], [{ DATABASE_OWNER_URL: both.DATABASE_OWNER_URL }, /^DATABASE_URL has to be/],
        [{ ...both, DATABASE_OWNER_URL: wrong.toString() }, /^The database does not take the login in DATABASE_OWNER_URL\..*DB_OWNER_PASSWORD.*troubleshooting\.md$/m],
      ] as const) expect(command(settings as Record<string, string>)).toMatchObject({ status: 1, stderr: expect.stringMatching(said) });
    });
  });
});

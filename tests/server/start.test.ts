// @vitest-environment node
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useRuntime, type Runtime } from "@/server/runtime";
import { start } from "@/server/start";
import { base, dropDatabases, migrated, operate, urlOf, withClient } from "./databases";
import { call, endWorld, person, token, world } from "./world";

afterAll(dropDatabases);

class Exit extends Error {}

/** What the start writes to the log before it ends the process. */
async function refused(settings: Record<string, string>): Promise<string> {
  for (const name of ["DATABASE_URL", "DATA_ENCRYPTION_KEY", "NEXTAUTH_SECRET", "NEXTAUTH_URL"]) vi.stubEnv(name, settings[name] ?? "");
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((line) => void lines.push(line));
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Exit(String(code));
  });
  await expect(start()).rejects.toThrow(new Exit("1"));
  return lines.join("\n");
}

describe("the start of the server", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    useRuntime(undefined);
  });

  const url = "postgresql://someone:a-password@127.0.0.1:1/none";
  const good = { DATABASE_URL: url, DATA_ENCRYPTION_KEY: randomBytes(32).toString("hex"), NEXTAUTH_SECRET: "a-secret", NEXTAUTH_URL: "http://localhost:3000" };

  it.each(["DATA_ENCRYPTION_KEY", "NEXTAUTH_SECRET", "DATABASE_URL"])("ends without %s, and names it", async (name) => {
    expect(await refused({ ...good, [name]: "" })).toContain(name);
  });

  it.each(["DATABASE_URL_USERS", "DB_USERS_HOST"])("points to the upgrade guide when %s says that the settings are of 4.x", async (name) => {
    expect(await refused({ ...good, DATA_ENCRYPTION_KEY: "" })).not.toContain("4.x");
    vi.stubEnv(name, "postgres");
    expect(await refused({ ...good, DATA_ENCRYPTION_KEY: "" })).toMatch(/4\.x.*changed nothing.*UPGRADING\.md/);
  });

  it.each(["sslmode=disable", "sslmode=no-verify", "ssl=0", "ssl=", "sslrootcert=/a-place", "sslnegotiation=direct"])("ends with DB_SSL=true and an address that says %s, and names the setting only", async (parameter) => {
    const settings = { ...good, DATABASE_URL: `${url}?schema=public&${parameter}` };
    expect(await refused(settings)).not.toContain("DB_SSL");
    vi.stubEnv("DB_SSL", "true");
    const said = await refused(settings);
    expect(said).toMatch(/With DB_SSL=true, DATABASE_URL may not have/);
    for (const value of [parameter, "a-password", "someone"]) expect(said).not.toContain(value);
    expect(await refused(good)).not.toContain("DB_SSL");
  });

  it.each(["oops", "-1", "0", "65536", "25.5"])("ends with SMTP_PORT=%s, and names it", async (port) => {
    vi.stubEnv("SMTP_PORT", port);
    expect(await refused(good)).toContain("SMTP_PORT");
  });

  it.runIf(base)("says once that it counts by the connection, unless it knows the proxies", async () => {
    const rt = await world("proxies", { SMTP_HOST: "localhost" });
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const said: string[] = [];
      vi.spyOn(console, "warn").mockImplementation((line) => void said.push(line));
      for (const [setting, lines] of [["", 1], ["yes", 1], ["0", 0], ["1", 0], ["cloudflare", 0]] as const) {
        said.length = 0;
        vi.stubEnv("TRUSTED_PROXY", setting);
        await start();
        expect(said.length, setting).toBe(lines);
        if (lines) expect(said[0]).toMatch(/TRUSTED_PROXY.*connection.*proxy/);
      }
    } finally {
      vi.useRealTimers();
      await endWorld(rt);
    }
  }, 60_000);

  it.runIf(base)("says that nobody can sign in while no way is set up", async () => {
    const rt = await world("nobody", { SMTP_HOST: "localhost" });
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const said: string[] = [];
      vi.spyOn(console, "warn").mockImplementation((line) => void said.push(line));
      vi.stubEnv("TRUSTED_PROXY", "0");
      const { secret } = rt.signIn;
      const way = { clientId: "a", clientSecret: "b" };
      for (const [ways, lines] of [[{}, 1], [{ github: way }, 0], [{ google: way }, 0], [{ mail: rt.signIn.mail }, 0]] as const) {
        said.length = 0;
        useRuntime({ ...rt, signIn: { secret, ...ways } });
        await start();
        expect(said.length, Object.keys(ways).join()).toBe(lines);
        if (lines) expect(said[0]).toMatch(/Nobody can sign in.*SMTP_HOST/);
      }
    } finally {
      vi.useRealTimers();
      await endWorld(rt);
    }
  }, 60_000);

  it.runIf(base)("ends on a database that was never made ready", async () => {
    expect(await refused({ ...good, DATABASE_URL: await migrated("start") })).toContain("InstanceError");
  }, 60_000);

  it.runIf(base)("serves from the schema that the address names", async () => {
    const rt = await world("schema", {}, "Lynx 5");
    try {
      const { rows } = await rt.pool.query("SELECT schemaname FROM pg_tables WHERE tablename = 'User'");
      expect(rows).toEqual([{ schemaname: "Lynx 5" }]);
      const who = await person(rt);
      const { body: made } = await call(who.session, "POST", "/collections", { json: { name: "Mine" } });
      const { body: listed } = await call(who.session, "GET", "/collections");
      expect(listed.data.map((c: { id: string }) => c.id)).toContain(made.id);
      expect((await call(who.session, "GET", "/items", { query: { q: "x" } })).status).toBe(200);
      expect((await call(who.session, "POST", "/tokens", { json: { name: "t", role: "read", scope: "all", expiresInDays: 1 } })).status).toBe(201);
    } finally {
      await endWorld(rt);
    }
  }, 60_000);

  it.runIf(base)("keeps every time right when the database is not in UTC", async () => {
    const rt = await world("zone");
    try {
      const plain = await withClient(urlOf("zone"), (c) => c.query("SHOW TimeZone"));
      expect(plain.rows).toEqual([{ TimeZone: "Asia/Kolkata" }]);
      const who = await person(rt);
      const { bearer, id } = await token(rt, who.id, "read");
      expect((await call({ bearer }, "GET", "/items")).status).toBe(200);
      const ended = new Date(Date.now() - 30 * 60_000);
      await withClient(urlOf("zone"), (c) => c.query(`UPDATE "ApiToken" SET "createdAt" = $1, "expiresAt" = $1 WHERE "id" = $2`, [ended.toISOString(), id]));
      expect((await rt.db.apiToken.findUniqueOrThrow({ where: { id } })).expiresAt).toEqual(ended);
      expect((await call({ bearer }, "GET", "/items")).status).toBe(401);
    } finally {
      await endWorld(rt);
    }
  }, 60_000);

  it("writes no value of a setting to the log", async () => {
    const log = await refused(good) + (await refused({ ...good, DATA_ENCRYPTION_KEY: "too-short-a-key" }));
    for (const value of ["a-password", "a-secret", "too-short-a-key", good.DATA_ENCRYPTION_KEY]) expect(log).not.toContain(value);
  });
});

describe.runIf(base)("npm run instance -- admin <user id>", () => {
  let rt: Runtime;
  beforeAll(async () => void (rt = await world("admin")), 60_000);
  afterAll(() => endWorld(rt));
  const command = (...args: string[]) => operate(["admin", ...args], { DATABASE_OWNER_URL: urlOf("admin") });

  it("gives the role to that account alone, while the server runs", async () => {
    const [chosen, other] = [await person(rt), await person(rt)];
    expect((await call(chosen.session, "GET", "/admin/settings")).status).toBe(404);
    const before = await rt.db.user.update({ where: { id: chosen.id }, data: { updatedAt: new Date(Date.now() + 60_000) } });
    expect(command(chosen.id)).toMatchObject({ status: 0, stderr: "", stdout: `${JSON.stringify({ admin: chosen.id }, null, 2)}\n` });
    expect((await call(chosen.session, "GET", "/admin/settings")).status).toBe(200);
    expect((await call(other.session, "GET", "/admin/settings")).status).toBe(404);
    // `updatedAt` grows with the change, and a second call changes nothing
    const updatedAt = async () => (await rt.db.user.findUniqueOrThrow({ where: { id: chosen.id } })).updatedAt.getTime();
    expect(await updatedAt()).toBe(before.updatedAt.getTime() + 1);
    expect(command(chosen.id)).toMatchObject({ status: 0, stderr: "" });
    expect(await updatedAt()).toBe(before.updatedAt.getTime() + 1);
  });

  it("changes nothing without the id of an account", async () => {
    for (const args of [["nobody"], []]) expect(command(...args).status).toBe(1);
    expect(await rt.db.user.count({ where: { role: "admin" } })).toBe(1);
  });
});

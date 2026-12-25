// @vitest-environment node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useRuntime, type Runtime } from "@/server/runtime";
import { start } from "@/server/start";
import { base, dropDatabases, migrated, urlOf } from "./databases";
import { call, endWorld, person, world } from "./world";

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

  it.runIf(base)("ends on a database that was never made ready", async () => {
    expect(await refused({ ...good, DATABASE_URL: await migrated("start") })).toContain("InstanceError");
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
  const command = (...args: string[]) =>
    spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", "admin", ...args], { encoding: "utf8", env: { PATH: process.env.PATH, DATABASE_URL: urlOf("admin") } as unknown as NodeJS.ProcessEnv });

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

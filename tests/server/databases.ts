import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import pg from "pg";
import type { Login } from "@/server/login";

/** The server of the migration tests. CI provides it, elsewhere the tests that need it are skipped. */
export const base = process.env.MIGRATE_TEST_DATABASE_URL;
// Run with this Node, because Windows starts no script by its name
const PRISMA = resolve(process.cwd(), "node_modules/prisma/build/index.js");
const made = new Set<string>();

const run = randomBytes(4).toString("hex");
const nameOf = (label: string) => `lp5_${run}_${label}`;
export function urlOf(label: string): string {
  const url = new URL(base!);
  url.pathname = `/${nameOf(label)}`;
  return url.toString();
}

/** The address with a schema, next to what it already says, such as `sslmode`. */
export function withSchema(address: string, schema?: string): string {
  const url = new URL(address);
  if (schema) url.searchParams.set("schema", schema);
  return url.toString();
}

export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

export async function withClient<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = await connect(url);
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** A new database, empty or a copy of another one. Returns its address. */
export async function database(label: string, copyOf?: string): Promise<string> {
  made.add(label);
  await withClient(base!, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS "${nameOf(label)}" WITH (FORCE)`);
    for (let tries = 0; ; tries++) {
      try {
        await c.query(`CREATE DATABASE "${nameOf(label)}"${copyOf ? ` TEMPLATE "${nameOf(copyOf)}"` : ""}`);
        // Far from UTC, as the server of an operator can be. A time that loses its offset shows then
        await c.query(`ALTER DATABASE "${nameOf(label)}" SET TimeZone TO 'Asia/Kolkata'`);
        return;
      } catch (error) {
        // A connection to the original that was just closed takes a moment to go
        if ((error as { code?: string }).code !== "55006" || tries === 50) throw error;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
  });
  return urlOf(label);
}

/** The login of the server for one of these databases, and its address. The owner is the login of the tests. */
export function serverOf(address: string): { login: Login; url: string } {
  const url = new URL(address);
  const login = { name: `${url.pathname.slice(1)}_server`, password: "it's a/made-up@password:5" };
  [url.username, url.password] = [login.name, encodeURIComponent(login.password)];
  return { login, url: url.toString() };
}

/** Both addresses of a database, as the commands of the operator take them. */
export const logins = (address: string) => ({ DATABASE_OWNER_URL: address, DATABASE_URL: serverOf(address).url });

export async function dropDatabases(): Promise<void> {
  if (made.size) await withClient(base!, async (c) => {
    for (const l of made) await c.query(`DROP DATABASE IF EXISTS "${nameOf(l)}" WITH (FORCE)`);
    // Afterwards, because a login can have rights in the database of another one
    for (const l of made) await c.query(`DROP ROLE IF EXISTS "${serverOf(urlOf(l)).login.name}"`);
  });
}

/** Runs the Prisma command line, as an operator does. */
export function prisma(args: string[], env: Record<string, string>): Promise<{ status: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [PRISMA, ...args], { env: { ...process.env, ...env } });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (status) => done({ status, output }));
  });
}

/** What differs between a database and schema.prisma, in the words of Prisma. */
export const differs = (url: string) =>
  prisma(["migrate", "diff", "--config=prisma/prisma.config.ts", "--from-config-datasource", "--to-schema", resolve("prisma/schema.prisma"), "--exit-code"], { DATABASE_URL: url });

/** Runs a command of the operator from its source, with these settings alone. */
export const operate = (args: string[], env: Record<string, string>) =>
  spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv });

/** A database that the migrations made: of version 5, or of one store of 4.x. */
export async function migrated(label: string, store?: string, schema?: string): Promise<string> {
  const url = withSchema(await database(label), schema);
  const [config, variable] = store ? [`-${store}`, `DATABASE_URL_${store.toUpperCase()}`] : ["", "DATABASE_URL"];
  const { status, output } = await prisma(["migrate", "deploy", `--config=prisma/prisma.config${config}.ts`], { [variable]: url });
  if (status !== 0) throw new Error(output);
  return url;
}

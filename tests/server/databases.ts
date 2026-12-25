import { spawn } from "node:child_process";
import { resolve } from "node:path";
import pg from "pg";

/** The server of the migration tests. CI provides it, elsewhere the tests that need it are skipped. */
export const base = process.env.MIGRATE_TEST_DATABASE_URL;
const PRISMA = resolve(process.cwd(), "node_modules/.bin/prisma");
const made = new Set<string>();

const nameOf = (label: string) => `lp5_${process.pid}_${label}`;
export function urlOf(label: string): string {
  const url = new URL(base!);
  url.pathname = `/${nameOf(label)}`;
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
    await c.query(`CREATE DATABASE "${nameOf(label)}"${copyOf ? ` TEMPLATE "${nameOf(copyOf)}"` : ""}`);
  });
  return urlOf(label);
}

export async function dropDatabases(): Promise<void> {
  if (made.size) await withClient(base!, async (c) => { for (const l of made) await c.query(`DROP DATABASE IF EXISTS "${nameOf(l)}" WITH (FORCE)`); });
}

/** Runs the Prisma command line, as an operator does. */
export function prisma(args: string[], env: Record<string, string>): Promise<{ status: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(PRISMA, args, { env: { ...process.env, ...env } });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (status) => done({ status, output }));
  });
}

/** A database with the schema of version 5, made by its migrations. */
export async function migrated(label: string): Promise<string> {
  const url = await database(label);
  const { status, output } = await prisma(["migrate", "deploy", "--config=prisma/prisma.config.ts"], { DATABASE_URL: url });
  if (status !== 0) throw new Error(output);
  return url;
}

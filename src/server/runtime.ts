import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { checkInstance, MAKE_ADMIN } from "./instance";
import { logError } from "./log";
import { readAddress, selectSchema } from "./schema";
import { readKeys, type Keys } from "./sealing";
import { readSettings, SettingError, type Settings } from "./settings";

/** Everything that a request needs from the outside. Made once, after the checks of the start. */
export type Runtime = Settings & {
  db: PrismaClient;
  pool: pg.Pool;
  keys: Keys;
};
/** The database, or one transaction on it. */
export type Db = Prisma.TransactionClient;

export async function makeRuntime(env: Record<string, string | undefined> = process.env): Promise<Runtime> {
  const keys = readKeys(env);
  const settings = readSettings(env);
  if (!URL.canParse(env.DATABASE_URL ?? "")) throw new SettingError("DATABASE_URL has to be the address of the database");
  const ssl = env.DB_SSL === "true" ? { ssl: { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== "false" } } : {};
  const { connectionString, schema } = readAddress(env.DATABASE_URL!);
  const pool = new pg.Pool({ connectionString, max: 10, ...ssl, onConnect: (client) => selectSchema(client, schema) });
  // Without a listener, one lost idle connection would end the process
  pool.on("error", (error) => logError("database connection", error));
  try {
    await checkInstance(pool, keys);
    await grantFirstAdmin(pool, env.SUPERADMIN_EMAIL);
  } catch (error) {
    await pool.end();
    throw error;
  }
  // A change waits for the lock of its account, and behind it for the one before
  const transactionOptions = { maxWait: 10_000, timeout: 30_000 };
  const db = new PrismaClient({ adapter: new PrismaPg(pool, { schema }), errorFormat: "minimal", log: [], transactionOptions });
  return { ...settings, db, pool, keys };
}

/** The verified owner of the configured address becomes admin. No sign-in and no request does this. */
export async function grantFirstAdmin(db: Pick<pg.Pool, "query">, address: string | undefined): Promise<void> {
  const email = address?.trim().toLowerCase();
  if (email) await db.query(`${MAKE_ADMIN} AND "email" = $1 AND "emailVerified" IS NOT NULL`, [email]);
}

// Next bundles the start hook and the routes apart, so the one runtime hangs on the process
const holder = globalThis as { lynxprompt5?: Promise<Runtime> };

/** Fails when this server may not serve, and tries again at the next call. */
export function runtime(): Promise<Runtime> {
  holder.lynxprompt5 ??= makeRuntime().catch((error) => {
    holder.lynxprompt5 = undefined;
    throw error;
  });
  return holder.lynxprompt5;
}

/** For tests: the runtime that every request takes. */
export const useRuntime = (made: Runtime | undefined) => void (holder.lynxprompt5 = made && Promise.resolve(made));

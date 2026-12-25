import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { LIMITS } from "../../packages/core/src";
import { checkInstance } from "./instance";
import { logError } from "./log";
import { readKeys, type Keys } from "./sealing";

/** Everything that a request needs from the outside. Made once, after the checks of the start. */
export type Runtime = {
  db: PrismaClient;
  pool: pg.Pool;
  keys: Keys;
  /** The one origin whose pages may write. */
  origin: string;
  maxInstanceBytes: number;
  signupClosedByOperator: boolean;
};
/** The database, or one transaction on it. */
export type Db = Prisma.TransactionClient;

/** A setting that the server cannot start with. Names the variable, never its value. */
export class SettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingError";
  }
}

type Env = Record<string, string | undefined>;

export function configuredOrigin(env: Env = process.env): string {
  const address = env.NEXTAUTH_URL || env.APP_URL || "";
  if (!URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) throw new SettingError("NEXTAUTH_URL has to be the address of this server");
  return new URL(address).origin;
}

function instanceBytes(env: Env): number {
  const text = env.INSTANCE_STORAGE_BYTES;
  if (!text) return LIMITS.storedBytesPerInstance;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new SettingError("INSTANCE_STORAGE_BYTES has to be a whole number of bytes");
  return Number(text);
}

export async function makeRuntime(env: Env = process.env): Promise<Runtime> {
  const keys = readKeys(env);
  const origin = configuredOrigin(env);
  const maxInstanceBytes = instanceBytes(env);
  if (!URL.canParse(env.DATABASE_URL ?? "")) throw new SettingError("DATABASE_URL has to be the address of the database");
  const ssl = env.DB_SSL === "true" ? { ssl: { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== "false" } } : {};
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10, ...ssl });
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
  const db = new PrismaClient({ adapter: new PrismaPg(pool), errorFormat: "minimal", log: [], transactionOptions });
  return { db, pool, keys, origin, maxInstanceBytes, signupClosedByOperator: env.ALLOW_SIGNUP === "false" };
}

/** The verified owner of the configured address becomes admin. No sign-in and no request does this. */
export async function grantFirstAdmin(db: Pick<pg.Pool, "query">, address: string | undefined): Promise<void> {
  const email = address?.trim().toLowerCase();
  if (email) await db.query(`UPDATE "User" SET "role" = 'admin' WHERE "email" = $1 AND "emailVerified" IS NOT NULL AND "role" <> 'admin'`, [email]);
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

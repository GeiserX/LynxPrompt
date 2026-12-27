import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { trustedProxy } from "@/lib/client-ip";
import { checkInstance, InstanceError, MAKE_ADMIN } from "./instance";
import { logError } from "./log";
import { checkServerLogin, connectionProblem, turnedAway } from "./login";
import { readAddress, selectSchema, tlsOf } from "./schema";
import { readKeys, type Keys } from "./sealing";
import { readSettings, SettingError, settingReader, type Settings } from "./settings";

/** Everything that a request needs from the outside. Made once, after the checks of the start. */
export type Runtime = Settings & {
  db: PrismaClient;
  pool: pg.Pool;
  keys: Keys;
};
/** The database, or one transaction on it. */
export type Db = Prisma.TransactionClient;

const NOT_LET_IN = "The database does not let the login in DATABASE_URL in. For a new installation run the command `fresh` or `import` once. After an update, a restore or a new password run `migrate`.";

export async function makeRuntime(env: Record<string, string | undefined> = process.env): Promise<Runtime> {
  const { read, done } = settingReader();
  const keys = read(() => readKeys(env));
  const settings = read(() => readSettings(env));
  read(() => {
    if (env.TRUSTED_PROXY && trustedProxy(env) === null) throw new SettingError("TRUSTED_PROXY has to be the number of reverse proxies in front of the server, 0 for none, or cloudflare");
  });
  read(() => {
    if (!URL.canParse(env.DATABASE_URL ?? "")) throw new SettingError("DATABASE_URL has to be the address of the database");
  });
  const tls = read(() => tlsOf(env, "DATABASE_URL"));
  done();
  const { connectionString, schema } = readAddress(env.DATABASE_URL!);
  const onConnect = async (client: pg.ClientBase) => {
    await selectSchema(client, schema);
    // The adapter of Prisma drops the offset of a time and takes it for UTC. In any other zone an ended login would live on
    await client.query("SET TimeZone TO 'UTC'");
  };
  const pool = new pg.Pool({ connectionString, max: 10, ...tls, onConnect });
  // Without a listener, one lost idle connection would end the process
  pool.on("error", (error) => logError("database connection", error));
  try {
    (await pool.connect().catch((error) => { throw turnedAway(error) ? error : connectionProblem(error, "DATABASE_URL"); })).release();
    await checkInstance(pool, keys);
    await checkServerLogin(pool);
    await grantFirstAdmin(pool, env.SUPERADMIN_EMAIL);
  } catch (error) {
    await pool.end();
    throw turnedAway(error) ? new InstanceError("server_login", NOT_LET_IN) : error;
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

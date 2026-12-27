import type { Client } from "pg";
import { freshStart, InstanceError, MAKE_ADMIN, rewrap } from "./instance";
import type { Login } from "./login";
import { migrate } from "./migrate";
import { readAddress, tlsOf } from "./schema";
import { ImportStop } from "./import/rules";
import { runImport } from "./import/run";
import { readSettings, SettingsError } from "./import/settings";
import { connectOwner } from "./import/source";
import { KeyError, readKeys, SealError } from "./sealing";
import { SettingError, signupAllowed } from "./settings";

// node instance.cjs fresh | import | migrate | rewrap | admin <user id>
//
// The commands of the operator, one file in the image next to the server. In a
// checkout they are `npm run instance -- <command>`. They print counts and ids, never what is in a
// row, an address of a person or a key.

/** The login that the server uses, for `migrate`, which makes it. */
function readLogin(env: Record<string, string | undefined>): Login {
  const url = URL.canParse(env.DATABASE_URL ?? "") ? new URL(env.DATABASE_URL!) : null;
  if (!url?.username) throw new SettingsError("DATABASE_URL has to be the address of the database, with the login of the server");
  const password = decodeURIComponent(url.password) || env.DB_PASSWORD || "";
  // PostgreSQL and its clients prepare every other character in ways of their own
  if (/[^ -~]/.test(password)) throw new SettingsError("The password in DATABASE_URL or DB_PASSWORD may have the letters, digits and signs of ASCII only. Make one with: openssl rand -hex 32");
  return { name: decodeURIComponent(url.username), password };
}

async function withTarget<T>(work: (db: Client) => Promise<T>): Promise<T> {
  if (!URL.canParse(process.env.DATABASE_OWNER_URL ?? "")) throw new SettingsError("DATABASE_OWNER_URL has to be the address of the database, with the login of its owner");
  const db = await connectOwner(process.env.DATABASE_OWNER_URL!, tlsOf(process.env, "DATABASE_OWNER_URL"));
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

const makeTables = (login: Login, db: Client, first?: () => Promise<void>) => migrate(db, readAddress(process.env.DATABASE_OWNER_URL!).schema, login, first);

const COMMANDS: Record<string, (id?: string) => Promise<unknown>> = {
  // Sign-up starts open, unless the operator closed it
  fresh: async () => {
    const [keys, login, signupOpen] = [readKeys(), readLogin(process.env), signupAllowed(process.env)];
    await withTarget((db) => makeTables(login, db, () => freshStart(db, keys, signupOpen)));
    return { ready: true };
  },
  import: async () => {
    const [keys, settings, login] = [readKeys(), readSettings(), readLogin(process.env)];
    return { ready: true, report: await runImport(settings, keys, undefined, (db, checks) => makeTables(login, db, checks)) };
  },
  migrate: async () => {
    const login = readLogin(process.env);
    return { migrated: await withTarget((db) => makeTables(login, db)) };
  },
  rewrap: async () => {
    const keys = readKeys();
    return { ready: true, sealedAgain: await withTarget((db) => rewrap(db, keys)) };
  },
  // Works while the server runs: every request reads the role again
  admin: async (id) => {
    if (!id) throw new SettingsError("Give the id of the account: admin <user id>");
    const { rowCount } = await withTarget(async (db) => {
      await db.query(`${MAKE_ADMIN} AND "id" = $1`, [id]);
      return db.query(`SELECT 1 FROM "User" WHERE "id" = $1`, [id]);
    });
    if (!rowCount) throw new SettingsError("There is no account with this id");
    return { admin: id };
  },
};

/** Only our own errors have a message that is safe to show. One of the database can quote a row. */
function explain(error: unknown): string {
  if (error instanceof ImportStop) return [`${error.code}: ${error.message}`, ...error.ids].join("\n");
  if (error instanceof InstanceError) return `${error.code}: ${error.message}`;
  if (error instanceof SettingsError || error instanceof SettingError || error instanceof KeyError || error instanceof SealError) return error.message;
  const { name, code, table, constraint } = error as Error & { code?: string; table?: string; constraint?: string };
  return ["failed", name, code, table, constraint].filter(Boolean).join(" ");
}

async function main(): Promise<void> {
  const [name, id] = process.argv.slice(2);
  if (!Object.hasOwn(COMMANDS, name ?? "")) throw new SettingsError(`Name one command: ${Object.keys(COMMANDS).join(", ")}`);
  process.stdout.write(`${JSON.stringify(await COMMANDS[name](id), null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${explain(error)}\n`);
  process.exitCode = 1;
});

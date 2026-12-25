import { freshStart, InstanceError, MAKE_ADMIN, rewrap } from "./instance";
import { turnedAway, type Login } from "./login";
import { migrate } from "./migrate";
import { readAddress, tlsOf } from "./schema";
import { ImportStop } from "./import/rules";
import { runImport } from "./import/run";
import { readSettings, SettingsError } from "./import/settings";
import { connect } from "./import/source";
import { KeyError, readKeys, SealError } from "./sealing";

// node instance.mjs fresh | import | migrate | rewrap | admin <user id>
//
// The commands of the operator, one file in the image next to the server. In a
// checkout they are `npm run instance -- <command>`. They print counts and ids, never what is in a
// row, an address of a person or a key.

/** The login that the server uses, for `migrate`, which makes it. */
function readLogin(env: Record<string, string | undefined>): Login {
  const url = URL.canParse(env.DATABASE_URL ?? "") ? new URL(env.DATABASE_URL!) : null;
  if (!url?.username) throw new SettingsError("DATABASE_URL has to be the address of the database, with the login of the server");
  return { name: decodeURIComponent(url.username), password: decodeURIComponent(url.password) || env.DB_PASSWORD || "" };
}

async function withTarget<T>(work: (db: Awaited<ReturnType<typeof connect>>) => Promise<T>): Promise<T> {
  if (!URL.canParse(process.env.DATABASE_OWNER_URL ?? "")) throw new SettingsError("DATABASE_OWNER_URL has to be the address of the database, with the login of its owner");
  const db = await connect(process.env.DATABASE_OWNER_URL!, tlsOf(process.env)).catch((error) => {
    throw turnedAway(error) ? new SettingsError("The database does not take the login in DATABASE_OWNER_URL") : error;
  });
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

const makeTables = (db: Awaited<ReturnType<typeof connect>>) => migrate(db, readAddress(process.env.DATABASE_OWNER_URL!).schema, readLogin(process.env));

const COMMANDS: Record<string, (id?: string) => Promise<unknown>> = {
  // Sign-up starts open, unless the operator closed it
  fresh: async () => {
    const keys = readKeys();
    await withTarget(async (db) => {
      await makeTables(db);
      await freshStart(db, keys, process.env.ALLOW_SIGNUP !== "false");
    });
    return { ready: true };
  },
  import: async () => {
    const [keys, settings] = [readKeys(), readSettings()];
    await withTarget(makeTables);
    return { ready: true, report: await runImport(settings, keys) };
  },
  migrate: async () => ({ migrated: await withTarget(makeTables) }),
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
  if (error instanceof SettingsError || error instanceof KeyError || error instanceof SealError) return error.message;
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

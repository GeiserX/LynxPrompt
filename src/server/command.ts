import { freshStart, InstanceError, MAKE_ADMIN, rewrap } from "./instance";
import { ImportStop } from "./import/rules";
import { runImport } from "./import/run";
import { readSettings, SettingsError } from "./import/settings";
import { connect } from "./import/source";
import { KeyError, readKeys, SealError } from "./sealing";

// npm run instance -- fresh | import | rewrap | admin <user id>
//
// The commands of the operator. They print counts and ids, never what is in a
// row, an address of a person or a key.

async function withTarget<T>(work: (db: Awaited<ReturnType<typeof connect>>) => Promise<T>): Promise<T> {
  if (!URL.canParse(process.env.DATABASE_URL ?? "")) throw new SettingsError("DATABASE_URL has to be the address of the database");
  const db = await connect(process.env.DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

const COMMANDS: Record<string, (id?: string) => Promise<unknown>> = {
  // Sign-up starts open, unless the operator closed it
  fresh: async () => {
    const keys = readKeys();
    await withTarget((db) => freshStart(db, keys, process.env.ALLOW_SIGNUP !== "false"));
    return { ready: true };
  },
  import: async () => {
    const keys = readKeys();
    return { ready: true, report: await runImport(readSettings(), keys) };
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

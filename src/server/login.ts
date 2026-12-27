import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Client, escapeIdentifier, escapeLiteral, type ClientBase } from "pg";
import database from "../../spec/database.json";
import { InstanceError } from "./instance";
import { mayNot } from "./schema";
import { SettingError } from "./settings";

type Queryable = Pick<ClientBase, "query">;

// The server signs in to PostgreSQL as a role that reads and writes rows, and
// owns nothing. The commands of the operator sign in as the owner of the tables,
// and `migrate` gives the server its role. The server never learns the address
// or the password of the owner.
export type Login = { name: string; password: string };

/** What PostgreSQL stores of a password (RFC 5803), so that the password itself is in no statement that a log could keep. The commands take ASCII only, which needs no other preparation. */
function verifier(text: string): string {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(text, salt, 4096, 32, "sha256");
  const hmac = (message: string) => createHmac("sha256", salted).update(message).digest();
  const stored = createHash("sha256").update(hmac("Client Key")).digest("base64");
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored}:${hmac("Server Key").toString("base64")}`;
}

/** Every right of the server, by table. The grants and the check both come from this list. */
const RIGHTS: Record<string, string[]> = {
  ...Object.fromEntries(Object.keys(database.tables).map((table) => [table, ["SELECT", "INSERT", "UPDATE", "DELETE"]])),
  // An admin opens and closes sign-up. The rest of this row belongs to the commands
  Instance: ["SELECT", 'UPDATE ("signupOpen")'],
  _prisma_migrations: ["SELECT"],
};

/** Whether a role may do more than that list says. Without a name: the role of this connection. */
async function mayMore(db: Queryable, name: string | null): Promise<boolean> {
  const { rows: [role] } = await db.query(
    // A role can take on every role that it belongs to, also where it does not inherit the rights. So it may belong to none
    `SELECT r.oid, r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
       OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid)
       OR EXISTS (SELECT FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND (d.deptype = 'o'
         -- A right on a function, a language, a tablespace, a setting and so on. The checks around this one look at the tables, the schemas and the database
         OR d.deptype = 'a' AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
           AND d.classid NOT IN ('pg_class'::regclass, 'pg_namespace'::regclass, 'pg_database'::regclass)))
       -- A function that PostgreSQL keeps from everyone, and that somebody gave to everyone
       OR EXISTS (SELECT FROM pg_init_privs i JOIN pg_proc p ON i.classoid = 'pg_proc'::regclass AND p.oid = i.objoid, aclexplode(p.proacl) x
         WHERE p.pronamespace = 'pg_catalog'::regnamespace AND x.grantee = 0 AND NOT EXISTS (SELECT FROM aclexplode(i.initprivs) y WHERE y.grantee = 0))
       OR has_database_privilege(r.oid, current_database(), 'CREATE')
       OR EXISTS (SELECT FROM pg_namespace n WHERE n.nspname !~ '^pg_(toast_)?temp_' AND has_schema_privilege(r.oid, n.oid, 'CREATE')) AS strong
     FROM pg_roles r WHERE r.rolname = COALESCE($1, current_user)`,
    [name]
  );
  if (role?.strong !== false) return true;
  // What the access lists of the tables and of their columns give to this role or to everyone (0)
  const { rows } = await db.query(
    `SELECT n.nspname = current_schema() AS here, c.relname AS "table", x.privilege_type AS "right", x.privilege_type || ' ("' || g.col || '")' AS part, x.is_grantable AS hands_on
     FROM (SELECT oid AS rel, NULL AS col, relacl AS acl FROM pg_class UNION ALL SELECT attrelid, attname, attacl FROM pg_attribute WHERE NOT attisdropped) g
       JOIN pg_class c ON c.oid = g.rel JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(g.acl) x
     WHERE x.grantee IN (0, $1) AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND has_schema_privilege($1, n.oid, 'USAGE')`,
    [role.oid]
  );
  return rows.some(({ here, table, right, part, hands_on }) => {
    // To read a table of somebody else is up to its owner. To write there is not for the server
    const rights = (here && Object.hasOwn(RIGHTS, table) && RIGHTS[table]) || ["SELECT"];
    return hands_on || !(rights.includes(right) || rights.includes(part));
  });
}

const MORE = "may do more than read and write rows. Name one that owns nothing, belongs to no other role, has no other rights, also not through PUBLIC, and is not the one in DATABASE_OWNER_URL.";

/** Fails when this PostgreSQL does not take the login with this password. */
async function trySignIn({ host, port, database, ssl }: Client, { name, password }: Login): Promise<void> {
  const client = new Client({ host, port, database, ssl, user: name, password, connectionTimeoutMillis: 10_000 });
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (error) {
    // The password was right, and this database has not let the login in yet
    if (mayNot(error)) return;
    if (!turnedAway(error)) throw connectionProblem(error, "DATABASE_URL");
    throw new InstanceError("server_login", "PostgreSQL does not take the login in DATABASE_URL with this password, and this command does not change it: the login also serves another database, or the one in DATABASE_OWNER_URL may not change it. Give the password that it has, change it yourself with ALTER ROLE, or name another login. Nothing was changed.");
  } finally {
    await client.end().catch(() => {});
  }
}

/** The role of the server ends up with exactly these rights, whatever it had. Part of the transaction of `migrate`. */
export async function letServerIn(db: Client, { name, password }: Login): Promise<void> {
  const role = escapeIdentifier(name);
  const { rows: [{ exists, database }] } = await db.query("SELECT current_database() AS database, EXISTS (SELECT FROM pg_roles WHERE rolname = $1) AS exists", [name]);
  let keep = false;
  await db.query("SAVEPOINT login");
  try {
    await db.query(`${exists ? "ALTER" : "CREATE"} ROLE ${role} LOGIN${password ? ` PASSWORD ${escapeLiteral(verifier(password))}` : ""}`);
  } catch (error) {
    if (!mayNot(error)) throw error;
    if (!exists) throw new InstanceError("server_login", "The login in DATABASE_OWNER_URL may not make the login of the server. Make the one that DATABASE_URL names by hand, and run this again. Nothing was changed.");
    // Somebody made it by hand, with its password
    keep = true;
  }
  // One login has one password in all databases, and the server of another one uses it. Asked after the change,
  // which waits for a command that changes the same login: then the rights that it gave are there to see
  if (!keep) keep = (await db.query(
    `SELECT FROM pg_shdepend d JOIN pg_roles r ON r.oid = d.refobjid AND d.refclassid = 'pg_authid'::regclass
     WHERE r.rolname = $1 AND d.dbid NOT IN (0, (SELECT oid FROM pg_database WHERE datname = current_database())) LIMIT 1`,
    [name]
  )).rowCount === 1;
  if (keep) {
    await db.query("ROLLBACK TO SAVEPOINT login");
    if (password) await trySignIn(db, { name, password });
  }

  const schema = escapeIdentifier((await db.query("SELECT current_schema() AS name")).rows[0].name);
  // Only our own tables: somebody else may have one in this schema
  const ours = Object.keys(RIGHTS).map(escapeIdentifier).join();
  await db.query(`REVOKE ALL ON ${ours} FROM PUBLIC, ${role}`);
  // PostgreSQL 14 and older let everyone make tables in `public`
  await db.query(`REVOKE CREATE ON SCHEMA ${schema} FROM PUBLIC, ${role}`);
  await db.query(`GRANT CONNECT ON DATABASE ${escapeIdentifier(database)} TO ${role}`);
  await db.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
  for (const [table, rights] of Object.entries(RIGHTS)) await db.query(`GRANT ${rights.join()} ON ${escapeIdentifier(table)} TO ${role}`);
  if (await mayMore(db, name)) throw new InstanceError("server_login", `The login of the server in DATABASE_URL ${MORE} Nothing was changed.`);
}

/** Every start of the server checks what it could do to the database. */
export async function checkServerLogin(db: Queryable): Promise<void> {
  if (await mayMore(db, null)) throw new InstanceError("server_login", `The login in DATABASE_URL ${MORE}`);
}

/** Whether the database refused the connection because it has no TLS. PostgreSQL gives the same code for a login that may not come in, and up to version 13 it writes "SSL off". */
const wantsTls = (error: unknown) => {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "28000" && /pg_hba\.conf.*, (no encryption|SSL off)$/.test(message ?? "");
};
/** Whether the database turned a login away, or lets it read nothing. */
export const turnedAway = (error: unknown) => mayNot(error) || !wantsTls(error) && ["28P01", "28000"].includes((error as { code?: string } | null)?.code ?? "");

/** Why there is no connection, by what the error says. The ones of the driver itself have no code, only a text that never changes. */
const CAUSES: [RegExp, (setting: string) => string][] = [
  [/^The server does not support SSL connections$/, (s) => `it offers no TLS, and DB_SSL=true or sslmode in ${s} asks for it`],
  [/CERT|^UNABLE_TO_|^HOSTNAME_MISMATCH$/, (s) => `LynxPrompt does not trust its certificate for the host in ${s}. DB_SSL=true with DB_SSL_REJECT_UNAUTHORIZED=false accepts any`],
  [/^(ENOTFOUND|EAI_AGAIN)$/, (s) => `the host name in ${s} is not known here`],
  [/^ECONNREFUSED$/, (s) => `nothing answers at the host and port in ${s}. Check both, and that the database runs`],
  [/^(ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN)$|timeout/, (s) => `the host in ${s} does not answer`],
  [/^3D000$/, (s) => `it does not have the database that ${s} names`],
  [/client password must be a/, (s) => `it asks for a password, and there is none in ${s} or PGPASSWORD`],
  [/^57P03$/, () => "it is starting or stopping. Try again in a moment"],
];

/** An error of the first connection in words. It names the setting to look at, and never what is in it: not the host, the login or the password. */
export function connectionProblem(error: unknown, setting: "DATABASE_URL" | "DATABASE_OWNER_URL"): SettingError {
  const { code, message } = error as Error & { code?: string };
  const cause = wantsTls(error)
    ? `it refuses this connection without TLS. If it takes connections with TLS only, as many hosted databases do, set DB_SSL=true. If not, its pg_hba.conf has no line for the login and the database in ${setting}`
    : CAUSES.find(([says]) => says.test(code ?? message))?.[1](setting) ?? `look at ${setting}${code ? ` (${code})` : ""}`;
  return new SettingError(`LynxPrompt cannot connect to the database: ${cause}`);
}

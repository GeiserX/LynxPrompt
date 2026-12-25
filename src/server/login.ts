import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { escapeIdentifier, escapeLiteral, type ClientBase } from "pg";
import database from "../../spec/database.json";
import { InstanceError } from "./instance";
import { mayNot } from "./schema";

type Queryable = Pick<ClientBase, "query">;

// The server signs in to PostgreSQL as a role that reads and writes rows, and
// owns nothing. The commands of the operator sign in as the owner of the tables,
// and `migrate` gives the server its role. The server never learns the address
// or the password of the owner.
export type Login = { name: string; password: string };

/** What PostgreSQL stores of a password (RFC 5803), so that the password itself is in no statement that a log could keep. */
function verifier(password: string): string {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, 4096, 32, "sha256");
  const hmac = (text: string) => createHmac("sha256", salted).update(text).digest();
  const stored = createHash("sha256").update(hmac("Client Key")).digest("base64");
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored}:${hmac("Server Key").toString("base64")}`;
}

/** Whether a role may do more than read and write rows. A superuser may all of this. Without a name: the role of this connection. */
async function mayMore(db: Queryable, name: string | null): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT r.rolcreaterole OR r.rolreplication
       OR has_database_privilege(r.oid, current_database(), 'CREATE') OR has_schema_privilege(r.oid, n.oid, 'CREATE')
       OR has_table_privilege(r.oid, h.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
       OR EXISTS (SELECT FROM pg_class c WHERE c.relnamespace = n.oid AND pg_has_role(r.oid, c.relowner, 'MEMBER'))
       OR EXISTS (SELECT FROM pg_roles p WHERE p.rolname IN ('pg_execute_server_program', 'pg_read_server_files', 'pg_write_server_files') AND pg_has_role(r.oid, p.oid, 'MEMBER')) AS more
     FROM pg_roles r, pg_namespace n JOIN pg_class h ON h.relnamespace = n.oid AND h.relname = '_prisma_migrations'
     WHERE r.rolname = COALESCE($1, current_user) AND n.nspname = current_schema()`,
    [name]
  );
  return rows[0]?.more !== false;
}

const MORE = "may do more than read and write rows. Name one that owns nothing, has no other rights and is not the one in DATABASE_OWNER_URL.";

/** The role of the server ends up with exactly these rights, whatever it had. Part of the transaction of `migrate`. */
export async function letServerIn(db: Queryable, { name, password }: Login): Promise<void> {
  const role = escapeIdentifier(name);
  const exists = (await db.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name])).rowCount;
  await db.query("SAVEPOINT login");
  try {
    await db.query(`${exists ? "ALTER" : "CREATE"} ROLE ${role} LOGIN${password ? ` PASSWORD ${escapeLiteral(verifier(password))}` : ""}`);
  } catch (error) {
    if (!mayNot(error)) throw error;
    if (!exists) throw new InstanceError("server_login", "The login in DATABASE_OWNER_URL may not make the login of the server. Make the one that DATABASE_URL names by hand, and run this again. Nothing was changed.");
    // Somebody made it by hand, with its password
    await db.query("ROLLBACK TO SAVEPOINT login");
  }

  const schema = escapeIdentifier((await db.query("SELECT current_schema() AS name")).rows[0].name);
  const tables = Object.keys(database.tables).filter((t) => t !== "Instance").map(escapeIdentifier).join();
  await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${role}`);
  // PostgreSQL 14 and older let everyone make tables in `public`
  await db.query(`REVOKE CREATE ON SCHEMA ${schema} FROM PUBLIC, ${role}`);
  await db.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
  await db.query(`GRANT SELECT ON "_prisma_migrations", "Instance" TO ${role}`);
  // An admin opens and closes sign-up. The rest of this row belongs to the commands
  await db.query(`GRANT UPDATE ("signupOpen") ON "Instance" TO ${role}`);
  await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables} TO ${role}`);
  if (await mayMore(db, name)) throw new InstanceError("server_login", `The login of the server in DATABASE_URL ${MORE} Nothing was changed.`);
}

/** Every start of the server checks what it could do to the database. */
export async function checkServerLogin(db: Queryable): Promise<void> {
  if (await mayMore(db, null)) throw new InstanceError("server_login", `The login in DATABASE_URL ${MORE}`);
}

/** Whether the database turned a login away, or lets it read nothing. */
export const turnedAway = (error: unknown) => mayNot(error) || ["28P01", "28000"].includes((error as { code?: string } | null)?.code ?? "");

import { randomBytes } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import type { ApiToken } from "@/generated/prisma/client";
import { LIMITS } from "../../packages/core/src";
import { need, ownId, sha256, type Who } from "./access";
import { ApiError, overLimit } from "./api/errors";
import { change, look, newId } from "./change";
import { page, type Paging } from "./pages";
import type { Db, Runtime } from "./runtime";

export type NewToken = { name: string; role: ApiToken["role"]; scope: ApiToken["scope"]; collectionId?: string; expiresInDays: number };

const COLUMNS = Prisma.sql`t."id", t."name", t."role"::text AS "role", t."scope"::text AS "scope", t."collectionId", t."lastFour",
  t."createdAt", t."expiresAt", t."lastUsedAt", t."revokedAt"`;
export const showToken = (t: Omit<ApiToken, "tokenHash" | "userId">) => ({
  id: t.id, name: t.name, role: t.role, scope: t.scope, collectionId: t.collectionId, lastFour: t.lastFour,
  createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt, revokedAt: t.revokedAt,
});

/** Behind the lock of the account. Which collection a new token may name, and whether there is room for one more. */
export async function checkNewToken(db: Db, userId: string, { role, collectionId }: Pick<NewToken, "role" | "collectionId">): Promise<void> {
  if (collectionId !== undefined) {
    const collection = await db.collection.findFirst({ where: { id: collectionId, userId } });
    if (!collection) throw new ApiError("not_found");
    if (role === "read_link" && collection.isPersonal) throw new ApiError("personal_collection");
  }
  await endExpiredLogins(db);
  const live = await db.apiToken.count({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } } });
  if (live >= LIMITS.tokensPerUser) throw overLimit("tokensPerUser", live + 1);
}

/** The secret is in the answer of this call and nowhere else. */
export async function insertToken(db: Db, userId: string, { name, role, scope, collectionId, expiresInDays }: NewToken) {
  const secret = `${role === "read_link" ? "lpr" : "lp"}_${randomBytes(32).toString("hex")}`;
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + expiresInDays * 86_400_000);
  const token = await db.apiToken.create({
    data: { id: newId(), userId, name, role, scope, collectionId, createdAt, expiresAt, tokenHash: sha256(secret), lastFour: secret.slice(-4) },
  });
  return { token, secret };
}

export async function createToken(rt: Runtime, who: Who, wanted: NewToken) {
  need(who, "token.create");
  const userId = ownId(who);
  return change(rt, who, userId, { bytes: false }, async (db) => {
    await checkNewToken(db, userId, wanted);
    const { token, secret } = await insertToken(db, userId, wanted);
    return { token: showToken(token), secret };
  });
}

export async function listTokens(rt: Runtime, who: Who, live: boolean, paging: Paging) {
  need(who, "token.list");
  await endExpiredLogins(rt.db);
  const where = [Prisma.sql`t."userId" = ${ownId(who)}`];
  if (live) where.push(Prisma.sql`t."revokedAt" IS NULL AND t."expiresAt" > ${new Date()}`);
  const order = [{ by: Prisma.sql`t."createdAt"`, down: true, type: "timestamptz" as const }, { by: Prisma.sql`t."id"`, type: "text" as const }];
  return look(rt, who, (db) => page(db, ["tokens", live], paging, { columns: COLUMNS, from: Prisma.sql`"ApiToken" t`, where, order }, showToken));
}

/**
 * Revokes tokens, and ends every approved CLI login that still holds one of
 * them. One that time ended before stays expired. The login goes first: every
 * change takes the rows in this order. The first date of a revoked token stays.
 */
export async function revokeTokens(db: Db, which: Prisma.ApiTokenWhereInput): Promise<void> {
  await endExpiredLogins(db);
  await db.cliSession.updateMany({ where: { status: "approved", token: { not: null }, apiToken: which }, data: { status: "denied", token: null } });
  await db.apiToken.updateMany({ where: { ...which, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function revokeToken(rt: Runtime, who: Who, id: string): Promise<void> {
  need(who, "token.revoke");
  const userId = ownId(who);
  await change(rt, who, userId, { bytes: false }, async (db) => {
    if (!(await db.apiToken.count({ where: { id, userId } }))) throw new ApiError("not_found");
    await revokeTokens(db, { id });
  });
}

export async function revokeThisToken(rt: Runtime, who: Who): Promise<void> {
  need(who, "token.revoke_self");
  if (who.kind !== "token") throw new ApiError("not_found");
  await change(rt, who, who.userId, { bytes: false }, (db) => revokeTokens(db, { id: who.id }));
}

/**
 * Time ran out before the terminal came: the token goes from the row and is
 * revoked. The login keeps its row for a while, to say why it is closed. Rows
 * that another request ends right now are left to it, so nobody waits in a circle.
 */
export async function endExpiredLogins(db: Db): Promise<void> {
  const now = new Date();
  await db.$executeRaw`
    WITH ended AS (
      UPDATE "CliSession" SET "token" = NULL WHERE "id" IN (
        SELECT "id" FROM "CliSession" WHERE "status" = 'approved' AND "token" IS NOT NULL AND "expiresAt" <= ${now} FOR UPDATE SKIP LOCKED
      ) RETURNING "apiTokenId"
    ) UPDATE "ApiToken" SET "revokedAt" = ${now} WHERE "id" IN (SELECT "apiTokenId" FROM ended) AND "revokedAt" IS NULL`;
}

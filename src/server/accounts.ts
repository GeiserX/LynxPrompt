import { may, need, ownId, type Who } from "./access";
import { LIMITS } from "../../packages/core/src";
import { invalid } from "./api/errors";
import { change, later, look, storedBytes } from "./change";
import type { Db, Runtime } from "./runtime";
import { endExpiredLogins } from "./tokens";

export async function getMe(rt: Runtime, who: Who) {
  need(who, "account.read");
  return look(rt, who, (db) => meNow(who, db));
}
async function meNow(who: Who, db: Db) {
  const userId = ownId(who);
  if (who.kind === "read_link") {
    const { expiresAt } = await db.apiToken.findUniqueOrThrow({ where: { id: who.id } });
    return { actor: "read_link", readLink: { collectionId: who.collectionId, expiresAt } };
  }
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, include: { collections: { where: { isPersonal: true }, select: { id: true } } } });
  if (!may(who, "account.read_email")) {
    const { id, name, role, scope, collectionId, expiresAt } = await db.apiToken.findUniqueOrThrow({ where: { id: (who as { id: string }).id } });
    return { actor: "token", account: { id: user.id, name: user.name }, token: { id, name, role, scope, collectionId, expiresAt } };
  }
  return {
    actor: "session",
    account: {
      id: user.id, name: user.name, email: user.email, role: user.role, canPublish: user.canPublish,
      personalCollectionId: user.collections[0].id, createdAt: user.createdAt,
    },
    storage: { usedBytes: await storedBytes(db, userId), maxBytes: LIMITS.storedBytesPerUser },
  };
}

export async function updateMe(rt: Runtime, who: Who, name: string) {
  need(who, "account.update");
  const userId = ownId(who);
  return change(rt, who, userId, { bytes: false }, async (db) => {
    const { updatedAt } = await db.user.findUniqueOrThrow({ where: { id: userId } });
    await db.user.update({ where: { id: userId }, data: { name, updatedAt: later(updatedAt) } });
    // Made before the commit: when it fails, nothing was saved
    return meNow(who, db);
  });
}

export async function deleteMe(rt: Runtime, who: Who, confirm: string): Promise<void> {
  need(who, "account.delete");
  const userId = ownId(who);
  await change(rt, who, userId, { bytes: true }, async (db) => {
    const { email } = await db.user.findUniqueOrThrow({ where: { id: userId } });
    if (confirm !== (email ?? userId)) throw invalid({ field: "confirm", reason: "value" });
    // What the account row does not take with it, or not in the right order
    await db.item.deleteMany({ where: { collection: { userId } } });
    await db.cliSession.deleteMany({ where: { userId } });
    await db.apiToken.deleteMany({ where: { userId } });
    if (email) await db.verificationToken.deleteMany({ where: { identifier: email } });
    await db.user.delete({ where: { id: userId } });
  });
}

/** Every browser session, and every approved CLI login whose token has not reached a terminal. */
export async function signOutEverywhere(rt: Runtime, who: Who): Promise<void> {
  need(who, "account.sign_out");
  const userId = ownId(who);
  await change(rt, who, userId, { bytes: false }, async (db) => {
    await db.session.deleteMany({ where: { userId } });
    await endExpiredLogins(db);
    const ended = await db.$queryRaw<{ apiTokenId: string }[]>`
      UPDATE "CliSession" SET "status" = 'denied', "token" = NULL
      WHERE "userId" = ${userId} AND "status" = 'approved' AND "token" IS NOT NULL RETURNING "apiTokenId"`;
    await db.apiToken.updateMany({ where: { id: { in: ended.map((e) => e.apiTokenId) }, revokedAt: null }, data: { revokedAt: new Date() } });
  });
}

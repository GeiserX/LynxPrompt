import { randomBytes } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { LIMITS, type ItemState } from "../../packages/core/src";
import { stillLive, type Who } from "./access";
import { ApiError, overLimit } from "./api/errors";
import type { Db, Runtime } from "./runtime";

export const newId = () => randomBytes(16).toString("hex");
/** A new `updatedAt`. It grows with every change, also within one millisecond. */
export const later = (before: Date) => new Date(Math.max(Date.now(), before.getTime() + 1));
/** The same in SQL, for a row that is not read before. */
export const laterInSql = (now: Date) => Prisma.sql`GREATEST(${now}::timestamptz, "updatedAt" + interval '1 millisecond')`;

/**
 * One transaction behind the lock of an account. `bytes` is for a change of the
 * stored bytes: it locks the instance first, so two accounts cannot share the
 * last room, and one order cannot deadlock. Whoever asks is checked again behind
 * the lock, and `work` checks access and bases again.
 */
export function change<T>(rt: Runtime, who: Who, ownerId: string, what: { bytes: boolean }, work: (db: Db) => Promise<T>): Promise<T> {
  return rt.db.$transaction(async (db) => {
    if (what.bytes) await db.$queryRaw`SELECT 1 FROM "Instance" FOR NO KEY UPDATE`;
    const owner = await db.$queryRaw<unknown[]>`SELECT 1 FROM "User" WHERE "id" = ${ownerId} FOR NO KEY UPDATE`;
    await stillLive(db, who);
    if (!owner.length) throw new ApiError("not_found");
    return work(db);
  });
}

/** Refuses when a person has not seen exactly these items as they are now. */
export function checkReviewed(rows: { id: string; currentVersion: number; updatedAt: Date }[], reviewed: ItemState[]): void {
  const now = rows.map((row): ItemState => ({ itemId: row.id, version: row.currentVersion, updatedAt: row.updatedAt.toISOString() }));
  const seen = new Map(reviewed.map((item) => [item.itemId, item]));
  const same = (item: ItemState) => seen.get(item.itemId)?.version === item.version && seen.get(item.itemId)?.updatedAt === item.updatedAt;
  if (reviewed.length !== now.length || !now.every(same)) throw new ApiError("review_outdated", { items: now });
}

/**
 * What a read shows comes from one moment: the credential, the access and the
 * rows. So nobody sees what came to a collection after it was closed to them.
 */
export function look<T>(rt: Runtime, who: Who, work: (db: Db) => Promise<T>): Promise<T> {
  return rt.db.$transaction(
    async (db) => {
      await stillLive(db, who);
      return work(db);
    },
    { isolationLevel: "RepeatableRead" }
  );
}

/** What a version counts towards the limits, in SQL. */
export const COUNTED = Prisma.sql`GREATEST(v."size", ${LIMITS.countedBytesPerVersion})`;

/** Stored bytes of one account, or of the whole instance. */
export async function storedBytes(db: Db, userId?: string): Promise<number> {
  const [{ total }] = userId
    ? await db.$queryRaw<{ total: bigint }[]>`
        SELECT COALESCE(SUM(${COUNTED}), 0)::bigint AS total FROM "Version" v
        JOIN "Item" i ON i."id" = v."itemId" JOIN "Collection" c ON c."id" = i."collectionId" WHERE c."userId" = ${userId}`
    : await db.$queryRaw<{ total: bigint }[]>`SELECT COALESCE(SUM(${COUNTED}), 0)::bigint AS total FROM "Version" v`;
  return Number(total);
}

/** Refuses a new version of `size` bytes when it does not fit. The account is named before the instance. */
export async function checkRoom(rt: Runtime, db: Db, userId: string, size: number): Promise<void> {
  const added = Math.max(size, LIMITS.countedBytesPerVersion);
  const mine = (await storedBytes(db, userId)) + added;
  if (mine > LIMITS.storedBytesPerUser) throw overLimit("storedBytesPerUser", mine);
  if ((await storedBytes(db)) + added > rt.maxInstanceBytes) throw new ApiError("instance_full");
}

import { Prisma } from "@/generated/prisma/client";
import { need, ownId, type Who } from "./access";
import { ApiError, invalid } from "./api/errors";
import { COUNTED, change, later, look, storedBytes } from "./change";
import { holds, page, type Paging } from "./pages";
import type { Db, Runtime } from "./runtime";

// Numbers and dates of the accounts, and two switches. Never a name or content of an item.

type Row = {
  id: string; name: string | null; email: string | null; role: string; canPublish: boolean;
  itemCount: number; storedBytes: bigint; createdAt: Date; lastLoginAt: Date | null;
};
const COLUMNS = Prisma.sql`u."id", u."name", u."email", u."role"::text AS "role", u."canPublish", u."createdAt", u."lastLoginAt",
  (SELECT count(*)::int FROM "Item" i JOIN "Collection" c ON c."id" = i."collectionId" WHERE c."userId" = u."id") AS "itemCount",
  (SELECT COALESCE(SUM(${COUNTED}), 0)::bigint FROM "Version" v JOIN "Item" i ON i."id" = v."itemId"
    JOIN "Collection" c ON c."id" = i."collectionId" WHERE c."userId" = u."id") AS "storedBytes"`;
const show = (row: Row) => ({
  id: row.id, name: row.name, email: row.email, role: row.role, canPublish: row.canPublish,
  itemCount: row.itemCount, storedBytes: Number(row.storedBytes), createdAt: row.createdAt, lastLoginAt: row.lastLoginAt,
});

/** Newest first. */
export async function listUsers(rt: Runtime, who: Who, q: string | undefined, paging: Paging) {
  need(who, "admin.users");
  const part = q?.trim();
  return look(rt, who, async (db) => {
    await stillAdmin(db, who);
    return page(
      db, ["users", part], paging,
      {
        columns: COLUMNS, from: Prisma.sql`"User" u`, where: part ? [holds([Prisma.sql`u."name"`, Prisma.sql`u."email"`], part)] : [],
        order: [{ by: Prisma.sql`u."createdAt"`, down: true, type: "timestamptz" }, { by: Prisma.sql`u."id"`, type: "text" }],
      },
      show
    );
  });
}

export async function setCanPublish(rt: Runtime, who: Who, userId: string, canPublish: boolean) {
  need(who, "admin.users");
  return change(rt, who, userId, { bytes: false }, async (db) => {
    await stillAdmin(db, who);
    const { updatedAt } = await db.user.findUniqueOrThrow({ where: { id: userId } });
    await db.user.update({ where: { id: userId }, data: { canPublish, updatedAt: later(updatedAt) } });
    const [row] = await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM "User" u WHERE u."id" = ${userId}`;
    return show(row);
  });
}

async function stillAdmin(db: Db, who: Who): Promise<void> {
  if (who.kind === "nobody" || !(await db.user.count({ where: { id: who.userId, role: "admin" } }))) throw new ApiError("not_found");
}

/** Whether a new account may be made now. */
export const signupIsOpen = async (rt: Runtime, db: Db): Promise<boolean> =>
  !rt.signupClosedByOperator && (await db.instance.findFirstOrThrow({ select: { signupOpen: true } })).signupOpen;

export async function getSettings(rt: Runtime, who: Who) {
  need(who, "admin.settings");
  return look(rt, who, async (db) => {
    await stillAdmin(db, who);
    return settingsNow(rt, db);
  });
}
const settingsNow = async (rt: Runtime, db: Db) => ({
  signupOpen: await signupIsOpen(rt, db), signupClosedByOperator: rt.signupClosedByOperator,
  storedBytes: await storedBytes(db), maxBytes: rt.maxInstanceBytes,
});

export async function updateSettings(rt: Runtime, who: Who, signupOpen: boolean) {
  need(who, "admin.settings");
  if (signupOpen && rt.signupClosedByOperator) throw invalid({ field: "signupOpen", reason: "value" });
  // `bytes` takes the lock of the instance, whose row this changes
  return change(rt, who, ownId(who), { bytes: true }, async (db) => {
    await stillAdmin(db, who);
    await db.instance.updateMany({ data: { signupOpen } });
    return settingsNow(rt, db);
  });
}

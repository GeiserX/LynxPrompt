import { Prisma } from "@/generated/prisma/client";
import { LIMITS } from "../../packages/core/src";
import { isMine, may, need, ownId, type Action, type Who } from "./access";
import { ApiError, overLimit } from "./api/errors";
import { change, later, look, newId } from "./change";
import { page, type Paging } from "./pages";
import type { Db, Runtime } from "./runtime";
import { open, seal } from "./sealing";
import { revokeTokens } from "./tokens";

const WITH = { user: { select: { canPublish: true } }, _count: { select: { items: true } } } satisfies Prisma.CollectionInclude;
type Row = Prisma.CollectionGetPayload<{ include: typeof WITH }>;

const placeOf = (row: Row) => ({ id: row.id, userId: row.userId, visibility: row.visibility, canPublish: row.user.canPublish });

/** The collection, when this actor may do this with it. */
async function collectionFor(db: Db, who: Who, action: Action, id: string): Promise<Row> {
  const row = await db.collection.findUnique({ where: { id }, include: WITH });
  if (!row) throw new ApiError("not_found");
  need(who, action, placeOf(row));
  return row;
}

type Shown = { id: string; name: string; description: string | null; visibility: string; isPersonal: boolean; items: number; createdAt: Date; updatedAt: Date };
const summary = (row: Shown) => ({
  id: row.id, name: row.name, description: row.description, visibility: row.visibility, personal: row.isPersonal,
  itemCount: row.items, createdAt: row.createdAt, updatedAt: row.updatedAt,
});

const openRoot = (rt: Runtime, row: Row) => row.repositoryRoot && open(rt.keys, "Collection.repositoryRoot", row.id, row.repositoryRoot).toString("utf8");
const sealRoot = (rt: Runtime, id: string, root: string | null | undefined) =>
  typeof root === "string" ? new Uint8Array(seal(rt.keys, "Collection.repositoryRoot", id, root)) : null;

const detail = (rt: Runtime, who: Who, row: Row) => ({
  ...summary({ ...row, items: row._count.items }),
  mine: isMine(who, row.userId),
  ...(may(who, "collection.read_root", placeOf(row)) ? { repositoryRoot: openRoot(rt, row) } : {}),
});

export async function listCollections(rt: Runtime, who: Who, paging: Paging) {
  need(who, "collection.list");
  const where = [Prisma.sql`c."userId" = ${ownId(who)}`];
  if ("scope" in who && who.scope === "collection") where.push(Prisma.sql`c."id" = ${who.collectionId}`);
  return look(rt, who, (db) =>
    page(
      db, ["collections"], paging,
      {
        columns: Prisma.sql`c."id", c."name", c."description", c."visibility"::text AS "visibility", c."isPersonal", c."createdAt", c."updatedAt",
          (SELECT count(*)::int FROM "Item" i WHERE i."collectionId" = c."id") AS "items"`,
        from: Prisma.sql`"Collection" c`, where,
        order: [{ by: Prisma.sql`c."isPersonal"`, down: true, type: "boolean" }, { by: Prisma.sql`lower(c."name")`, type: "text" }, { by: Prisma.sql`c."id"`, type: "text" }],
      },
      summary
    )
  );
}

export const getCollection = (rt: Runtime, who: Who, id: string) =>
  look(rt, who, async (db) => detail(rt, who, await collectionFor(db, who, "collection.read", id)));

type Texts = { name?: string; description?: string | null; repositoryRoot?: string | null };

export async function createCollection(rt: Runtime, who: Who, texts: Texts & { name: string }) {
  need(who, "collection.create");
  const userId = ownId(who);
  return change(rt, who, userId, { bytes: false }, async (db) => {
    const count = await db.collection.count({ where: { userId } });
    if (count >= LIMITS.collectionsPerUser) throw overLimit("collectionsPerUser", count + 1);
    const id = newId();
    const now = new Date();
    const data = { id, userId, name: texts.name, description: texts.description ?? null, repositoryRoot: sealRoot(rt, id, texts.repositoryRoot), createdAt: now, updatedAt: now };
    return detail(rt, who, await db.collection.create({ data, include: WITH }));
  });
}

/** A change of one collection behind the lock of its owner. The checks run in the order of the contract. */
async function changeOne<T>(
  rt: Runtime, who: Who, action: Action, id: string, baseUpdatedAt: Date, refusesPersonal: boolean, work: (db: Db, row: Row) => Promise<T>
): Promise<T> {
  const { userId } = await collectionFor(rt.db, who, action, id);
  return change(rt, who, userId, { bytes: false }, async (db) => {
    const row = await collectionFor(db, who, action, id);
    if (refusesPersonal && row.isPersonal) throw new ApiError("personal_collection");
    if (baseUpdatedAt.getTime() !== row.updatedAt.getTime()) throw new ApiError("changed_since_read", { currentUpdatedAt: row.updatedAt });
    return work(db, row);
  });
}

export const updateCollection = (rt: Runtime, who: Who, id: string, { baseUpdatedAt, repositoryRoot, ...texts }: Texts & { baseUpdatedAt: Date }) =>
  changeOne(rt, who, "collection.update", id, baseUpdatedAt, texts.name !== undefined, async (db, row) => {
    const root = repositoryRoot === undefined ? {} : { repositoryRoot: sealRoot(rt, id, repositoryRoot) };
    return detail(rt, who, await db.collection.update({ where: { id }, data: { ...texts, ...root, updatedAt: later(row.updatedAt) }, include: WITH }));
  });

export const deleteCollection = (rt: Runtime, who: Who, id: string, baseUpdatedAt: Date) =>
  changeOne(rt, who, "collection.delete", id, baseUpdatedAt, true, async (db, row) => {
    if (row._count.items) throw new ApiError("collection_not_empty", { itemCount: row._count.items });
    await revokeTokens(db, { collectionId: id });
    await db.collection.delete({ where: { id } });
  });

export type ItemVersion = { itemId: string; version: number };

export const publishCollection = (rt: Runtime, who: Who, id: string, baseUpdatedAt: Date, reviewed: ItemVersion[]) =>
  changeOne(rt, who, "collection.publish", id, baseUpdatedAt, true, async (db, row) => {
    const items = await db.item.findMany({ where: { collectionId: id }, select: { id: true, currentVersion: true }, orderBy: { id: "asc" } });
    const seen = new Map(reviewed.map((r) => [r.itemId, r.version]));
    if (reviewed.length !== items.length || items.some((i) => seen.get(i.id) !== i.currentVersion)) {
      throw new ApiError("review_outdated", { items: items.map((i) => ({ itemId: i.id, version: i.currentVersion })) });
    }
    return setVisibility(rt, who, db, row, "public");
  });

export const unpublishCollection = (rt: Runtime, who: Who, id: string, baseUpdatedAt: Date) =>
  changeOne(rt, who, "collection.unpublish", id, baseUpdatedAt, false, (db, row) => setVisibility(rt, who, db, row, "private"));

async function setVisibility(rt: Runtime, who: Who, db: Db, row: Row, visibility: Row["visibility"]) {
  if (row.visibility === visibility) return detail(rt, who, row);
  return detail(rt, who, await db.collection.update({ where: { id: row.id }, data: { visibility, updatedAt: later(row.updatedAt) }, include: WITH }));
}

/** For the export: every collection of the account, as its owner sees it. */
export const exportedCollections = async (rt: Runtime, db: Db, who: Who) =>
  (await db.collection.findMany({ where: { userId: ownId(who) }, include: WITH, orderBy: { id: "asc" } })).map((row) => detail(rt, who, row));

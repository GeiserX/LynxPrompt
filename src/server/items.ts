import { Prisma } from "@/generated/prisma/client";
import type { ItemKind } from "@/generated/prisma/enums";
import {
  checkKind, checkSet, editFiles, headOf, LIMITS, manifestOf, manifestText, openZip, pathRule, readZip, Refused, reviewOf, writeZip,
  type FileContent, type ItemState, type Manifest, type Review,
} from "../../packages/core/src";
import { isMine, may, need, type Action, type Place, type Who } from "./access";
import { ApiError, fromRefused, invalid, overLimit } from "./api/errors";
import { checkRepositoryPath, description as descriptionRule, name as nameRule } from "./api/input";
import { change, checkReviewed, checkRoom, later, laterInSql, look, newId } from "./change";
import { holdsWords, page, type Key, type Page, type Paging } from "./pages";
import type { Db, Runtime } from "./runtime";
import { open, seal } from "./sealing";

// Items and their versions. Every change is one transaction behind the lock of
// the account, and it checks access and its bases again there.

/** One item with its current version and what decides about access. */
type Row = {
  id: string; collectionId: string; kind: ItemKind; name: string; description: string | null; currentVersion: number;
  createdAt: Date; updatedAt: Date; userId: string; visibility: "private" | "public"; canPublish: boolean;
  versionId: string; size: number; fileCount: number;
};
/** Only one item at a time shows its sealed path, so lists do not read it. */
type FullRow = Row & { repositoryPath: Uint8Array | null };
const COLUMNS = Prisma.sql`i."id", i."collectionId", i."kind"::text AS "kind", i."name", i."description", i."currentVersion",
  i."createdAt", i."updatedAt", c."userId", c."visibility"::text AS "visibility", u."canPublish", v."id" AS "versionId", v."size", v."fileCount"`;
const FROM = Prisma.sql`"Item" i JOIN "Collection" c ON c."id" = i."collectionId" JOIN "User" u ON u."id" = c."userId"
  JOIN "Version" v ON v."itemId" = i."id" AND v."number" = i."currentVersion"`;

const placeOf = (row: Row): Place => ({ id: row.collectionId, userId: row.userId, visibility: row.visibility, canPublish: row.canPublish });
const rowsOf = (db: Db, ids: string[]) => db.$queryRaw<FullRow[]>`SELECT ${COLUMNS}, i."repositoryPath" FROM ${FROM} WHERE i."id" = ANY(${ids})`;

/** The item, when this actor may do this with it. */
async function itemFor(db: Db, who: Who, action: Action, itemId: string): Promise<FullRow> {
  const [row] = await rowsOf(db, [itemId]);
  if (!row) throw new ApiError("not_found");
  need(who, action, placeOf(row));
  return row;
}

/** Where an item is, for whoever may read it. Reads and opens nothing that is sealed. */
export const findItem = (rt: Runtime, who: Who, itemId: string): Promise<{ id: string; collectionId: string }> =>
  look(rt, who, async (db) => {
    const [row] = await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM ${FROM} WHERE i."id" = ${itemId}`;
    if (!row) throw new ApiError("not_found");
    need(who, "item.read", placeOf(row));
    return row;
  });

export async function collectionPlace(db: Db, collectionId: string): Promise<Place> {
  const row = await db.collection.findUnique({ where: { id: collectionId }, include: { user: { select: { canPublish: true } } } });
  if (!row) throw new ApiError("not_found");
  return { id: row.id, userId: row.userId, visibility: row.visibility, canPublish: row.user.canPublish };
}

// ---- answers

const publicSummary = (row: Row) => ({
  id: row.id, collectionId: row.collectionId, kind: row.kind, name: row.name, description: row.description,
  version: row.currentVersion, size: row.size, fileCount: row.fileCount, createdAt: row.createdAt, updatedAt: row.updatedAt,
});
const summary = (who: Who, row: Row) => ({ ...publicSummary(row), mine: isMine(who, row.userId) });

async function manifestFor(rt: Runtime, db: Db, versionId: string): Promise<Manifest> {
  const { manifest } = await db.version.findUniqueOrThrow({ where: { id: versionId }, select: { manifest: true } });
  return openManifest(rt, versionId, manifest);
}
/**
 * The manifest of a version. Its rules held when this server sealed it, and only
 * then the seal opens, so a read looks at the shape alone. To check every path
 * again would let one item hold up all the others.
 */
export function openManifest(rt: Runtime, versionId: string, sealed: Uint8Array): Manifest {
  const manifest = JSON.parse(open(rt.keys, "Version.manifest", versionId, sealed).toString("utf8")) as Manifest;
  if (manifest?.format !== 1 || !Array.isArray(manifest.files)) throw new Error("not a manifest");
  return manifest;
}

export const openPath = (rt: Runtime, row: { id: string; repositoryPath: Uint8Array | null }) =>
  row.repositoryPath && open(rt.keys, "Item.repositoryPath", row.id, row.repositoryPath).toString("utf8");
const sealPath = (rt: Runtime, itemId: string, path: string | null | undefined) =>
  typeof path === "string" ? new Uint8Array(seal(rt.keys, "Item.repositoryPath", itemId, path)) : null;

async function detail(rt: Runtime, db: Db, who: Who, row: FullRow, manifest?: Manifest) {
  return {
    ...summary(who, row),
    manifest: manifest ?? (await manifestFor(rt, db, row.versionId)),
    ...(may(who, "item.read_placement", placeOf(row)) ? { repositoryPath: openPath(rt, row) } : {}),
  };
}

/**
 * Reads an item and its files before the lock. A version that went between the
 * two reads was replaced by a newer one, so the second try finds that.
 */
async function again<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if ((error as { code?: string }).code !== "P2025") throw error;
    return read();
  }
}

export const getItem = (rt: Runtime, who: Who, itemId: string) =>
  look(rt, who, async (db) => detail(rt, db, who, await itemFor(db, who, "item.read", itemId)));

/** The same with its files, for a page that shows both. Two reads could get two versions. */
export const readItem = (rt: Runtime, who: Who, itemId: string) =>
  look(rt, who, async (db) => {
    const row = await itemFor(db, who, "item.read", itemId);
    need(who, "item.download", placeOf(row));
    return { item: await detail(rt, db, who, row), files: await currentFiles(rt, db, row) };
  });

type ItemFilter = { collection?: string; kind?: ItemKind; q?: string; sort: "updated" | "name" };
const TEXTS = [Prisma.sql`i."name"`, Prisma.sql`i."description"`];
const byId: Key = { by: Prisma.sql`i."id"`, type: "text" };
const byUpdate: Key[] = [{ by: Prisma.sql`i."updatedAt"`, down: true, type: "timestamptz" }, byId];
const ofKind = (kind?: ItemKind) => (kind ? [Prisma.sql`i."kind"::text = ${kind}`] : []);

export const listItems = (rt: Runtime, who: Who, filter: ItemFilter, paging: Paging): Promise<Page<ReturnType<typeof summary>>> =>
  look(rt, who, async (db) => {
    const where = [...ofKind(filter.kind), ...holdsWords(TEXTS, filter.q)];
    if (filter.collection) {
      need(who, "item.list", await collectionPlace(db, filter.collection));
      where.push(Prisma.sql`c."id" = ${filter.collection}`);
    } else {
      if (who.kind === "nobody") throw new ApiError("sign_in_required");
      where.push(Prisma.sql`c."userId" = ${who.userId}`);
      if (who.kind !== "session" && who.scope === "collection") where.push(Prisma.sql`c."id" = ${who.collectionId}`);
    }
    const order: Key[] = filter.sort === "name" ? [{ by: Prisma.sql`lower(i."name")`, type: "text" }, byId] : byUpdate;
    return page<Row, ReturnType<typeof summary>>(db, ["items", filter], paging, { columns: COLUMNS, from: FROM, where, order }, (row) => summary(who, row));
  });

export function searchPublic(rt: Runtime, filter: { kind?: ItemKind; q?: string }, paging: Paging) {
  type PublicRow = Row & { collectionName: string };
  return page(
    rt.db, ["public", filter], paging,
    {
      columns: Prisma.sql`${COLUMNS}, c."name" AS "collectionName"`, from: FROM, order: byUpdate,
      where: [Prisma.sql`c."visibility" = 'public' AND u."canPublish"`, ...ofKind(filter.kind), ...holdsWords(TEXTS, filter.q)],
    },
    (row: PublicRow) => ({ ...publicSummary(row), collectionName: row.collectionName })
  );
}

// ---- files

/** The stored zip, as the server wrote it. */
export async function archiveOf(rt: Runtime, db: Db, versionId: string): Promise<Buffer> {
  const { archive } = await db.version.findUniqueOrThrow({ where: { id: versionId }, select: { archive: true } });
  return open(rt.keys, "Version.archive", versionId, archive);
}

/** The files of a zip that the server wrote. An imported version may be above the limits, so none of them counts here. */
export const filesIn = (zip: Uint8Array, size: number): FileContent[] =>
  openZip(zip, Infinity).map((entry) => ({ path: entry.shown, executable: entry.executable, data: entry.unpack(size)! }));
export const filesOf = async (rt: Runtime, db: Db, version: { id: string; size: number }) => filesIn(await archiveOf(rt, db, version.id), version.size);
const currentFiles = (rt: Runtime, db: Db, row: Row) => filesOf(rt, db, { id: row.versionId, size: row.size });

export const downloadItem = (rt: Runtime, who: Who, itemId: string) =>
  look(rt, who, async (db) => {
    const row = await itemFor(db, who, "item.download", itemId);
    return { zip: await archiveOf(rt, db, row.versionId), version: row.currentVersion, name: row.name };
  });

export const reviewItem = (rt: Runtime, who: Who, itemId: string) => look(rt, who, async (db) => reviewRow(rt, db, await itemFor(db, who, "item.review", itemId)));
const reviewRow = async (rt: Runtime, db: Db, row: Row): Promise<Review> =>
  reviewOf(row.kind, await currentFiles(rt, db, row), { ...textsOf(row), itemId: row.id, version: row.currentVersion });
const textsOf = (row: Row) => ({ name: row.name, description: row.description, updatedAt: row.updatedAt.toISOString() });

/** Runs the file rules and turns what they refuse into an answer. */
function rules<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw error instanceof Refused ? fromRefused(error) : error;
  }
}

// ---- changes

type Base = { baseVersion: number; baseCollectionId?: string };

const changedItem = (row: Row) => new ApiError("changed_since_read", { itemId: row.id, currentUpdatedAt: row.updatedAt });
/** The version is compared before the collection, over all items of the change. */
function checkBases(changes: { row: Row; base: Base }[]): void {
  for (const { row, base } of changes) {
    if (base.baseVersion !== row.currentVersion) {
      throw new ApiError("version_conflict", { itemId: row.id, baseVersion: base.baseVersion, currentVersion: row.currentVersion });
    }
  }
  for (const { row, base } of changes) if (base.baseCollectionId !== undefined && base.baseCollectionId !== row.collectionId) throw changedItem(row);
}

async function basedItem(db: Db, who: Who, action: Action, itemId: string, base: Base): Promise<FullRow> {
  const row = await itemFor(db, who, action, itemId);
  checkBases([{ row, base }]);
  return row;
}

/** What a new version stores, sealed for its own row. */
function newVersion(rt: Runtime, itemId: string, number: number, files: FileContent[], manifest: Manifest, note: string | undefined) {
  const id = newId();
  const sealed = (column: "Version.archive" | "Version.manifest" | "Version.note", plain: string | Uint8Array) => new Uint8Array(seal(rt.keys, column, id, plain));
  return {
    id, itemId, number, fileCount: files.length, size: files.reduce((sum, f) => sum + f.data.length, 0),
    archive: sealed("Version.archive", writeZip(files)),
    manifest: sealed("Version.manifest", manifestText(manifest)),
    note: note === undefined ? null : sealed("Version.note", note),
    createdAt: new Date(),
  };
}

type NewItem = {
  collectionId: string; kind: ItemKind; name?: string; description?: string | null; repositoryPath?: string | null; note?: string; publicReviewed: boolean;
};

/** The name and the description in SKILL.md. `checkKind` has found both there. */
const headOfSkill = (files: FileContent[]) => headOf(files.find((f) => f.path === "SKILL.md")!);

function nameFromFiles(kind: ItemKind, files: FileContent[]): string {
  const from = kind === "skill" ? headOfSkill(files).name! : files[0].path;
  const result = nameRule.safeParse(from);
  if (result.success) return result.data;
  const tooLong = [...from.trim()].length > LIMITS.nameCharacters;
  throw invalid({ field: "meta.name", ...(tooLong ? { reason: "limit", limit: "nameCharacters" } : { reason: "value" }) });
}

/** Null for a text with a character that the database does not keep, which a YAML escape can write. */
const descriptionFromFiles = (kind: ItemKind, files: FileContent[]): string | null =>
  (kind === "skill" && descriptionRule.safeParse(headOfSkill(files).description).data) || null;

export async function createItem(rt: Runtime, who: Who, meta: NewItem, archive: Uint8Array) {
  const place = await collectionPlace(rt.db, meta.collectionId);
  need(who, "item.create", place);
  checkRepositoryPath(meta.repositoryPath);
  const files = rules(() => {
    const read = readZip(archive, "create");
    checkKind(meta.kind, read);
    return read;
  });
  const name = meta.name ?? nameFromFiles(meta.kind, files);
  // Null says that there is none
  const description = meta.description === undefined ? descriptionFromFiles(meta.kind, files) : meta.description;
  const manifest = manifestOf(files);
  const id = newId();
  const version = newVersion(rt, id, 1, files, manifest, meta.note);

  return change(rt, who, place.userId, { bytes: true }, async (db) => {
    const now = await collectionPlace(db, meta.collectionId);
    need(who, "item.create", now);
    const items = await db.item.count({ where: { collection: { userId: now.userId } } });
    if (items >= LIMITS.itemsPerUser) throw overLimit("itemsPerUser", items + 1);
    await checkRoom(rt, db, now.userId, version.size);
    if (now.visibility === "public" && !meta.publicReviewed) {
      const texts = { name, description, updatedAt: null };
      throw new ApiError("review_required", { reviews: [reviewOf(meta.kind, files, { ...texts, itemId: null, version: null }) satisfies Review] });
    }
    await db.item.create({
      data: {
        id, collectionId: now.id, kind: meta.kind, name, description, currentVersion: 1,
        repositoryPath: sealPath(rt, id, meta.repositoryPath), createdAt: version.createdAt, updatedAt: version.createdAt,
      },
    });
    await db.version.create({ data: version });
    return detail(rt, db, who, (await rowsOf(db, [id]))[0], manifest);
  });
}

type NewContent = Required<Base> & { note?: string; publicReviewed: boolean };

/** Adds `files` as the next version, unless they equal the current one. `sourceId` is the version that they come from. */
async function addVersion(rt: Runtime, who: Who, action: "item.save" | "item.restore", row: FullRow, meta: NewContent, files: FileContent[], sourceId?: string) {
  const manifest = manifestOf(files);
  let version: ReturnType<typeof newVersion> | undefined;
  if (manifestText(manifest) !== manifestText(await manifestFor(rt, rt.db, row.versionId))) {
    rules(() => checkKind(row.kind, files));
    version = newVersion(rt, row.id, row.currentVersion + 1, files, manifest, meta.note);
  }

  return change(rt, who, row.userId, { bytes: version !== undefined }, async (db) => {
    const now = await basedItem(db, who, action, row.id, meta);
    // Its files were read before the lock, and it can be deleted since
    if (sourceId && !(await db.version.count({ where: { id: sourceId } }))) throw new ApiError("not_found");
    // Compared with the current version of `row`, which still is the current one: the base says so
    if (!version) return { created: false, item: await detail(rt, db, who, now, manifest) };
    await checkRoom(rt, db, now.userId, version.size);
    if (now.visibility === "public" && !meta.publicReviewed) {
      throw new ApiError("review_required", { reviews: [reviewOf(row.kind, files, { ...textsOf(now), itemId: row.id, version: null }) satisfies Review] });
    }
    await db.version.create({ data: version });
    await db.item.update({ where: { id: row.id }, data: { currentVersion: version.number, updatedAt: later(now.updatedAt) } });
    return { created: true, item: await detail(rt, db, who, (await rowsOf(db, [row.id]))[0], manifest) };
  });
}

/** An edit of the base version: minus `deleted`, plus the files in the zip. */
export const saveVersion = (rt: Runtime, who: Who, itemId: string, meta: NewContent & { deleted: string[] }, archive?: Uint8Array) =>
  again(async () => {
    const row = await basedItem(rt.db, who, "item.save", itemId, meta);
    // The base is the current version, and a version never changes, so its files can be read before the lock
    const base = await currentFiles(rt, rt.db, row);
    const files = rules(() => editFiles(base, meta.deleted, archive ? readZip(archive, "edit") : []));
    return addVersion(rt, who, "item.save", row, meta, files);
  });

export const restoreVersion = (rt: Runtime, who: Who, itemId: string, number: number, meta: NewContent) =>
  again(async () => {
    const row = await basedItem(rt.db, who, "item.restore", itemId, meta);
    const old = await rt.db.version.findUnique({ where: { itemId_number: { itemId, number } }, select: { id: true, size: true } });
    if (!old) throw new ApiError("not_found");
    const stored = await filesOf(rt, rt.db, old);
    // An imported version may break a rule of today
    const files = rules(() => {
      const paths = stored.flatMap(({ path }) => (pathRule(path) ? [{ path, rule: pathRule(path) }] : []));
      if (paths.length) throw new Refused("path_refused", { paths });
      checkSet(stored.map((f) => f.path));
      return editFiles(stored, [], []);
    });
    return addVersion(rt, who, "item.restore", row, meta, files, old.id);
  });

type ItemUpdate = { baseUpdatedAt: Date; baseVisibility?: Place["visibility"]; name?: string; description?: string | null; repositoryPath?: string | null };

export async function updateItem(rt: Runtime, who: Who, itemId: string, { baseUpdatedAt, baseVisibility, repositoryPath, ...texts }: ItemUpdate) {
  const { userId } = await itemFor(rt.db, who, "item.update", itemId);
  return change(rt, who, userId, { bytes: false }, async (db) => {
    const row = await itemFor(db, who, "item.update", itemId);
    if (repositoryPath !== undefined && row.kind === "skill") throw invalid({ field: "repositoryPath", reason: "value" });
    checkRepositoryPath(repositoryPath);
    if (baseUpdatedAt.getTime() !== row.updatedAt.getTime()) throw changedItem(row);
    // Publishing a collection leaves its items as they are, so only this says that everyone would read the new texts
    if (row.visibility === "public" && baseVisibility === "private") throw changedItem(row);
    const path = repositoryPath === undefined ? {} : { repositoryPath: sealPath(rt, itemId, repositoryPath) };
    await db.item.update({ where: { id: itemId }, data: { ...texts, ...path, updatedAt: later(row.updatedAt) } });
    return detail(rt, db, who, (await rowsOf(db, [itemId]))[0]);
  });
}

export async function deleteItem(rt: Runtime, who: Who, itemId: string, base: Required<Base>): Promise<void> {
  const { userId } = await itemFor(rt.db, who, "item.delete", itemId);
  await change(rt, who, userId, { bytes: true }, async (db) => {
    await basedItem(db, who, "item.delete", itemId, base);
    await db.item.delete({ where: { id: itemId } });
  });
}

export type Move = { items: ({ itemId: string } & Required<Base>)[]; toCollectionId: string; reviewed?: ItemState[] };

/** All of them or none. */
export async function moveItems(rt: Runtime, who: Who, move: Move) {
  const target = await collectionPlace(rt.db, move.toCollectionId);
  // Whether it may publish comes after the access to every item
  if (!may(who, "item.move_in", target)) throw new ApiError("not_found");
  let unseen: Row[] = [];
  const items = await change(rt, who, target.userId, { bytes: false }, async (db) => {
    const to = await collectionPlace(db, move.toCollectionId);
    const ids = move.items.map((i) => i.itemId);
    const found = new Map((await rowsOf(db, ids)).map((row) => [row.id, row]));
    const changes = move.items.map((base) => {
      const row = found.get(base.itemId);
      if (!row) throw new ApiError("not_found");
      need(who, "item.move_out", placeOf(row));
      return { row, base };
    });
    need(who, "item.move_in", to);
    checkBases(changes);
    const there = changes.flatMap(({ row }, i) => (row.collectionId === to.id ? [{ field: `items.${i}.itemId`, reason: "value" as const }] : []));
    if (there.length) throw invalid(...there);
    if (to.visibility === "public") {
      if (!move.reviewed) {
        unseen = changes.map((c) => c.row);
        return [];
      }
      checkReviewed(changes.map((c) => c.row), move.reviewed);
    }
    await db.$executeRaw`UPDATE "Item" SET "collectionId" = ${to.id},
      "updatedAt" = ${laterInSql(new Date())} WHERE "id" = ANY(${ids})`;
    const moved = new Map((await rowsOf(db, ids)).map((row) => [row.id, row]));
    return ids.map((id) => summary(who, moved.get(id)!));
  });
  if (unseen.length) {
    // Read outside the lock, one after the other: it can be the whole library
    const reviews: Review[] = [];
    for (const row of unseen) reviews.push(await reviewRow(rt, rt.db, row));
    throw new ApiError("review_required", { reviews });
  }
  return { items };
}

// ---- history

type VersionRow = { id: string; number: number; size: number; fileCount: number; hasNote: boolean; current: boolean; createdAt: Date };
const versionSummary = ({ id, number, size, fileCount, hasNote, current, createdAt }: VersionRow) => ({ id, number, size, fileCount, hasNote, current, createdAt });
// Which version is current comes from the same query, because another one can become it between two
const VERSION = Prisma.sql`v."id", v."number", v."size", v."fileCount", v."note" IS NOT NULL AS "hasNote", v."number" = i."currentVersion" AS "current", v."createdAt"`;
const VERSIONS = Prisma.sql`"Version" v JOIN "Item" i ON i."id" = v."itemId"`;

export const listVersions = (rt: Runtime, who: Who, itemId: string, paging: Paging) =>
  look(rt, who, async (db) => {
    await itemFor(db, who, "history.list", itemId);
    return page<VersionRow, ReturnType<typeof versionSummary>>(
      db, ["versions", itemId], paging,
      {
        columns: VERSION, from: VERSIONS, where: [Prisma.sql`v."itemId" = ${itemId}`], order: [{ by: Prisma.sql`v."number"`, down: true, type: "int" }],
      },
      versionSummary
    );
  });

export const getVersion = (rt: Runtime, who: Who, itemId: string, number: number) =>
  look(rt, who, async (db) => {
    await itemFor(db, who, "history.read", itemId);
    const [v] = await db.$queryRaw<(VersionRow & { note: Uint8Array | null; manifest: Uint8Array })[]>`
      SELECT ${VERSION}, v."note", v."manifest" FROM ${VERSIONS} WHERE v."itemId" = ${itemId} AND v."number" = ${number}`;
    if (!v) throw new ApiError("not_found");
    return {
      ...versionSummary(v),
      note: v.note && open(rt.keys, "Version.note", v.id, v.note).toString("utf8"),
      manifest: openManifest(rt, v.id, v.manifest),
    };
  });

/** With the name of the item, for the name of the download. */
export const namedVersion = (rt: Runtime, who: Who, itemId: string, number: number) =>
  look(rt, who, async (db) => {
    const { name } = await itemFor(db, who, "history.download", itemId);
    const v = await db.version.findUnique({ where: { itemId_number: { itemId, number } }, select: { id: true, archive: true } });
    if (!v) throw new ApiError("not_found");
    return { zip: open(rt.keys, "Version.archive", v.id, v.archive), name };
  });
export const downloadVersion = async (rt: Runtime, who: Who, itemId: string, number: number) => (await namedVersion(rt, who, itemId, number)).zip;

export async function deleteVersion(rt: Runtime, who: Who, itemId: string, number: number, base: Base): Promise<void> {
  const { userId } = await itemFor(rt.db, who, "history.delete", itemId);
  await change(rt, who, userId, { bytes: true }, async (db) => {
    const row = await basedItem(db, who, "history.delete", itemId, base);
    if (number === row.currentVersion) throw new ApiError("current_version", { currentVersion: number });
    const { count } = await db.version.deleteMany({ where: { itemId, number } });
    if (!count) throw new ApiError("not_found");
    await db.item.update({ where: { id: itemId }, data: { updatedAt: later(row.updatedAt) } });
  });
}

/** For the export: `item.json` in pieces, and which versions follow it. The versions come one by one, because all together can be longer than memory. */
export async function exportedItem(rt: Runtime, db: Db, itemId: string, which: "all" | "current") {
  const [row] = await rowsOf(db, [itemId]);
  const stored = await db.version.findMany({
    where: { itemId, ...(which === "current" ? { number: row.currentVersion } : {}) }, select: { id: true, number: true, size: true }, orderBy: { number: "asc" },
  });
  async function* item(): AsyncGenerator<Buffer> {
    // Up to the bracket that opens the list
    yield Buffer.from(JSON.stringify({ ...publicSummary(row), repositoryPath: openPath(rt, row), versions: [] }, null, 2).slice(0, -"]\n}".length));
    for (const [i, { id }] of stored.entries()) {
      const v = await db.version.findUniqueOrThrow({ where: { id }, omit: { archive: true } });
      const version = {
        id, number: v.number, createdAt: v.createdAt,
        note: v.note && open(rt.keys, "Version.note", id, v.note).toString("utf8"),
        manifest: openManifest(rt, id, v.manifest),
      };
      yield Buffer.from(`${i ? "," : ""}\n${JSON.stringify(version, null, 2)}`.replaceAll("\n", "\n    "));
    }
    yield Buffer.from("\n  ]\n}\n");
  }
  return { item: item(), stored };
}

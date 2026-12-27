import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { sha256 } from "./access";
import { invalid } from "./api/errors";
import type { Db } from "./runtime";

/** One column of an order. The last one of a list is always the id. */
export type Key = { by: Prisma.Sql; down?: boolean; type: "text" | "timestamptz" | "boolean" | "int" };
export type Paging = { limit: number; cursor?: string };
export type Page<T> = { data: T[]; nextCursor: string | null };

/** The same filters are the same list, in whatever order somebody wrote them down. */
const inOrder = (_: string, value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;

const badCursor = () => invalid({ field: "cursor", reason: "value" });
const FITS: Record<Key["type"], (value: unknown) => boolean> = {
  text: (v) => typeof v === "string" && !v.includes("\0"),
  // A day that the calendar has. The database knows no year 0
  timestamptz: (v) => typeof v === "string" && z.iso.datetime({ precision: 3 }).safeParse(v).success && !v.startsWith("0000"),
  boolean: (v) => typeof v === "boolean",
  int: (v) => Number.isInteger(v) && Math.abs(v as number) < 2 ** 31,
};

/**
 * One page of `SELECT columns FROM from WHERE where`, after the row that the
 * cursor names. The cursor holds the keys of that row, so a row that changes or
 * goes meanwhile does not break the list. `list` names the list with its
 * filters: a cursor of another one is refused.
 */
export async function page<Row, T>(
  db: Db,
  list: unknown[],
  { limit, cursor }: Paging,
  q: { columns: Prisma.Sql; from: Prisma.Sql; where: Prisma.Sql[]; order: Key[] },
  show: (row: Row) => T
): Promise<Page<T>> {
  const name = sha256(JSON.stringify(list, inOrder)).slice(0, 16);
  const where = [...q.where];
  if (cursor !== undefined) {
    let keys: unknown;
    try {
      keys = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch {
      throw badCursor();
    }
    if (!Array.isArray(keys) || keys.length !== q.order.length + 1 || keys[0] !== name) throw badCursor();
    const values = keys.slice(1);
    if (!q.order.every((key, i) => FITS[key.type](values[i]))) throw badCursor();
    const value = (i: number) => Prisma.sql`${values[i]}::${Prisma.raw(q.order[i].type)}`;
    const after = q.order.map((key, i) => {
      const same = q.order.slice(0, i).map((k, j) => Prisma.sql`${k.by} = ${value(j)}`);
      return Prisma.sql`(${Prisma.join([...same, Prisma.sql`${key.by} ${Prisma.raw(key.down ? "<" : ">")} ${value(i)}`], " AND ")})`;
    });
    where.push(Prisma.sql`(${Prisma.join(after, " OR ")})`);
  }
  const keys = Prisma.join(q.order.map((key, i) => Prisma.sql`${key.by} AS ${Prisma.raw(`"key${i}"`)}`));
  const order = Prisma.join(q.order.map((key) => Prisma.sql`${key.by} ${Prisma.raw(key.down ? "DESC" : "ASC")}`));
  const rows = await db.$queryRaw<(Row & Record<string, unknown>)[]>`
    SELECT ${q.columns}, ${keys} FROM ${q.from}
    WHERE ${where.length ? Prisma.join(where, " AND ") : Prisma.sql`true`}
    ORDER BY ${order} LIMIT ${limit + 1}`;
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    data: rows.slice(0, limit).map(show),
    nextCursor: last ? Buffer.from(JSON.stringify([name, ...q.order.map((_, i) => last[`key${i}`])])).toString("base64url") : null,
  };
}

/** Every word has to be in one of the columns, whatever its case. */
export const holdsWords = (columns: Prisma.Sql[], words: string | undefined): Prisma.Sql[] =>
  (words ?? "").split(/\s+/).filter(Boolean).map((word) => holds(columns, word));
export const holds = (columns: Prisma.Sql[], part: string): Prisma.Sql =>
  Prisma.sql`(${Prisma.join(columns.map((c) => Prisma.sql`strpos(lower(${composed(c)}), lower(${part.normalize("NFC")})) > 0`), " OR ")})`;
/** An accent can be a character of its own or a part of its letter, and both look the same. Only a database in UTF-8 can join them. */
const composed = (c: Prisma.Sql) => Prisma.sql`CASE WHEN getdatabaseencoding() = 'UTF8' THEN normalize(COALESCE(${c}, ''), NFC) ELSE COALESCE(${c}, '') END`;

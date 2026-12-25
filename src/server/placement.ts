import { readManifest } from "../../packages/core/src";
import { hasPlace } from "@/lib/commands";
import type { Who } from "./access";
import { getCollection } from "./collections";
import { openPath } from "./items";
import type { Runtime } from "./runtime";
import { open } from "./sealing";

type Row = { id: string; name: string; kind: "instructions" | "agent" | "mcp"; repositoryPath: Uint8Array | null; versionId: string; manifest: Uint8Array };

/** The items of a collection that a client cannot place by itself, by name. One of them stops a command for the whole collection. */
export async function withoutPlace(rt: Runtime, who: Who, collectionId: string): Promise<{ id: string; name: string }[]> {
  const { mine } = await getCollection(rt, who, collectionId);
  const rows = await rt.db.$queryRaw<Row[]>`
    SELECT i."id", i."name", i."kind"::text AS "kind", i."repositoryPath", v."id" AS "versionId", v."manifest"
    FROM "Item" i JOIN "Version" v ON v."itemId" = i."id" AND v."number" = i."currentVersion"
    WHERE i."collectionId" = ${collectionId} AND i."kind"::text <> 'skill' ORDER BY i."name", i."id"`;
  return rows.filter((row) => {
    const [file] = readManifest(open(rt.keys, "Version.manifest", row.versionId, row.manifest).toString("utf8")).files;
    // Others do not learn the folder, and their client does not either
    return !hasPlace({ kind: row.kind, file: file.path, repositoryPath: mine ? openPath(rt, row) : null });
  }).map(({ id, name }) => ({ id, name }));
}

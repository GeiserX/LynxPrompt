import { LIMITS, ZipWriter } from "../../packages/core/src";
import { plainName } from "@/lib/plain-name";
import { need, ownId, stillLive, type Who } from "./access";
import { ApiError } from "./api/errors";
import { exportedCollections } from "./collections";
import { exportedItem, filesOf } from "./items";
import { logError } from "./log";
import type { Runtime } from "./runtime";
import { Spool } from "./spool";

// An export keeps one connection and one snapshot open while the client reads.
// So an account has one at a time, the server a few, none lasts for ever, and
// one that nobody reads ends soon.
const MOST = 3;
const LONGEST_MS = LIMITS.exportMinutes * 60_000;
const STALLED_MS = LIMITS.exportStallSeconds * 1000;
/** What a client takes in one go, so a slow line is not one that stands still. */
const PIECE = 64 * 1024;
const running = new Set<string>();

export { plainName };
/** The plain name with the id, which no other item has. */
export const folderOf = (name: string, id: string) => [plainName(name), id].filter(Boolean).join("-");

/** One streamed zip. When something fails on the way it breaks off before the end record. */
export function exportMe(rt: Runtime, who: Who, versions: "all" | "current"): ReadableStream<Uint8Array> {
  need(who, "account.export");
  const userId = ownId(who);
  if (running.has(userId) || running.size >= MOST) throw new ApiError("rate_limited", { retryAfterSeconds: 60 });
  running.add(userId);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const out = writable.getWriter();
  // To abort a stream does not end a write that waits for the client, so each one also waits for this
  let over: Error | undefined;
  let giveUp = (_: Error) => {};
  const stop = (error: Error) => giveUp((over = error));
  /** Waits until the client has taken it, so one version is in memory at a time. */
  async function send(data: Uint8Array): Promise<void> {
    for (let at = 0; at < data.length; at += PIECE) {
      if (over) throw over;
      const timer = setTimeout(stop, STALLED_MS, new Error("nobody reads the export"));
      await new Promise<void>((done, fail) => {
        giveUp = fail;
        out.write(data.subarray(at, at + PIECE)).then(done, fail);
      }).finally(() => clearTimeout(timer));
    }
  }
  const zip = new ZipWriter();
  // The directory of the zip grows with every file and goes out last
  const records = new Spool();
  const json = (path: string, value: unknown) => send(zip.file({ path, data: Buffer.from(`${JSON.stringify(value, null, 2)}\n`), executable: false }));

  const timer = setTimeout(stop, LONGEST_MS, new Error("the export took too long"));
  const work = rt.db.$transaction(
    async (db) => {
      await stillLive(db, who);
      const { id, name, email, emailVerified, role, canPublish, termsAcceptedAt, termsVersion, privacyAcceptedAt, privacyVersion, lastLoginAt, createdAt, updatedAt } =
        await db.user.findUniqueOrThrow({ where: { id: userId } });
      await json("account.json", {
        id, name, email, emailVerified, role, canPublish, termsAcceptedAt, termsVersion, privacyAcceptedAt, privacyVersion, lastLoginAt, createdAt, updatedAt,
      });
      await json("collections.json", await exportedCollections(rt, db, who));
      const items = await db.item.findMany({ where: { collection: { userId } }, select: { id: true, name: true }, orderBy: { id: "asc" } });
      for (const { id: itemId, name: called } of items) {
        const folder = `items/${folderOf(called, itemId)}`;
        const { item, stored } = await exportedItem(rt, db, itemId, versions);
        for await (const bytes of zip.stream(`${folder}/item.json`, item)) await send(bytes);
        for (const version of stored) {
          for (const file of await filesOf(rt, db, version)) await send(zip.file({ ...file, path: `${folder}/versions/${version.number}/${file.path}` }));
          await records.add(zip.takeRecords());
        }
      }
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: LONGEST_MS }
  );
  void work
    .then(async () => {
      for await (const bytes of records.read()) await send(bytes);
      for (const bytes of zip.endPieces()) await send(bytes);
      await out.close();
    })
    .catch((error) => {
      logError("export broke off", error);
      // Ends only when the client comes back, so nothing waits for it
      void out.abort(error).catch(() => {});
    })
    .finally(async () => {
      clearTimeout(timer);
      await records.close().catch((error) => logError("export: temporary file", error));
      running.delete(userId);
    });
  return readable;
}

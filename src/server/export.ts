import { ZipWriter } from "../../packages/core/src";
import { need, ownId, type Who } from "./access";
import { ApiError } from "./api/errors";
import { exportedCollections } from "./collections";
import { exportedItem, filesOf } from "./items";
import { logError } from "./log";
import type { Runtime } from "./runtime";

// An export keeps one connection and one snapshot open while the client reads.
// So an account has one at a time, the server a few, and none lasts for ever.
const MOST = 3;
const LONGEST_MS = 15 * 60_000;
const running = new Set<string>();

/** One streamed zip. When something fails on the way it breaks off before the end record. */
export function exportMe(rt: Runtime, who: Who, versions: "all" | "current"): ReadableStream<Uint8Array> {
  need(who, "account.export");
  const userId = ownId(who);
  if (running.has(userId) || running.size >= MOST) throw new ApiError("rate_limited", { retryAfterSeconds: 60 });
  running.add(userId);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const out = writable.getWriter();
  const zip = new ZipWriter();
  // Waits until the client has taken it, so one version is in memory at a time
  const put = (path: string, data: Uint8Array, executable = false) => out.write(zip.file({ path, data, executable }));
  const json = (path: string, value: unknown) => put(path, Buffer.from(`${JSON.stringify(value, null, 2)}\n`));

  const timer = setTimeout(() => void out.abort(new Error("the export took too long")).catch(() => {}), LONGEST_MS);
  const work = rt.db.$transaction(
    async (db) => {
      const { id, name, email, emailVerified, role, canPublish, termsAcceptedAt, termsVersion, privacyAcceptedAt, privacyVersion, lastLoginAt, createdAt, updatedAt } =
        await db.user.findUniqueOrThrow({ where: { id: userId } });
      await json("account.json", {
        id, name, email, emailVerified, role, canPublish, termsAcceptedAt, termsVersion, privacyAcceptedAt, privacyVersion, lastLoginAt, createdAt, updatedAt,
      });
      await json("collections.json", await exportedCollections(rt, db, who));
      const items = await db.item.findMany({ where: { collection: { userId } }, select: { id: true }, orderBy: { id: "asc" } });
      for (const { id: itemId } of items) {
        const { item, stored } = await exportedItem(rt, db, itemId, versions);
        await json(`items/${itemId}/item.json`, item);
        for (const version of stored) {
          for (const file of await filesOf(rt, db, version)) await put(`items/${itemId}/versions/${version.number}/${file.path}`, file.data, file.executable);
        }
      }
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: LONGEST_MS }
  );
  void work
    .then(async () => {
      await out.write(zip.end());
      await out.close();
    })
    .catch((error) => {
      logError("export broke off", error);
      return out.abort(error).catch(() => {});
    })
    .finally(() => {
      clearTimeout(timer);
      running.delete(userId);
    });
  return readable;
}

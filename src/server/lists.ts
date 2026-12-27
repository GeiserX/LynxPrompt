import { LIMITS } from "../../packages/core/src";
import { ownId, type Who } from "./access";
import { listCollections } from "./collections";
import type { Page, Paging } from "./pages";
import type { Runtime } from "./runtime";
import { listTokens } from "./tokens";

/** Every page of a short list. Only for lists that a limit keeps short. */
export async function all<T>(read: (paging: Paging) => Promise<Page<T>>): Promise<T[]> {
  const out: T[] = [];
  for (let cursor: string | undefined; ; ) {
    const { data, nextCursor } = await read({ limit: LIMITS.pageSizeMax, cursor });
    out.push(...data);
    if (!nextCursor) return out;
    cursor = nextCursor;
  }
}

/** For the owner in a session. Personal first, then by name. `shared`: a read link opens it now. `hidden`: it is marked public, but others cannot see it while the account cannot publish. */
export async function allCollections(rt: Runtime, who: Who) {
  const [collections, tokens, owner] = await Promise.all([
    all((paging) => listCollections(rt, who, paging)), all((paging) => listTokens(rt, who, true, paging)),
    rt.db.user.findUnique({ where: { id: ownId(who) }, select: { canPublish: true } }),
  ]);
  const shared = new Set(tokens.filter((t) => t.role === "read_link").map((t) => t.collectionId));
  return collections.map((c) => ({ ...c, shared: shared.has(c.id), hidden: c.visibility === "public" && !owner?.canPublish }));
}

/** The collections as a page offers them, to save something in or to move it to. */
export const placesOf = (collections: Awaited<ReturnType<typeof allCollections>>) => collections.map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public", shared: c.shared, hidden: c.hidden, items: c.itemCount, createdAt: c.createdAt }));

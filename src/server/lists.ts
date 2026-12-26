import { LIMITS } from "../../packages/core/src";
import type { Who } from "./access";
import { listCollections } from "./collections";
import type { Page, Paging } from "./pages";
import type { Runtime } from "./runtime";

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

/** Personal first, then by name. */
export const allCollections = (rt: Runtime, who: Who) => all((paging) => listCollections(rt, who, paging));

/** The collections as a page offers them, to save something in or to move it to. */
export const placesOf = (collections: Awaited<ReturnType<typeof allCollections>>) => collections.map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public" }));

import type { MetadataRoute } from "next";
import { getClientIP } from "@/lib/client-ip";
import { searchPublic } from "@/server/items";
import { limitRate } from "@/server/rate";
import { visitor } from "@/server/web";

export const dynamic = "force-dynamic";
const MOST_PAGES = 10;

/** The open pages, and the public items that changed last. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { rt } = await visitor();
  const { site, origin } = rt;
  const items: MetadataRoute.Sitemap = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; n < MOST_PAGES; n++) {
    const { data, nextCursor } = await searchPublic(rt, {}, { limit: 100, cursor });
    for (const item of data) {
      if (!seen.has(item.collectionId)) items.push({ url: `${origin}/c/${item.collectionId}` });
      seen.add(item.collectionId);
      items.push({ url: `${origin}/c/${item.collectionId}/${item.id}`, lastModified: item.updatedAt });
    }
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return [...["/", "/public", "/security", ...(site.privacy ? ["/privacy"] : []), ...(site.terms ? ["/terms"] : [])].map((path) => ({ url: origin + path })), ...items];
}

import type { MetadataRoute } from "next";
import { visitor } from "@/server/web";

export const dynamic = "force-dynamic";

/** Private pages answer 404 or lead to the sign-in, so this only saves requests. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const { rt } = await visitor();
  return { rules: { userAgent: "*", disallow: ["/api/", "/library", "/settings", "/admin", "/new", "/share", "/signin"] }, sitemap: `${rt.origin}/sitemap.xml` };
}

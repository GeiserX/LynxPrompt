/**
 * Reads a variable when the code runs. Next.js writes `process.env.NEXT_PUBLIC_*`
 * into every bundle at build time, so a literal gives the value of the image
 * build and not the one of the container. A computed key is never inlined.
 */
export const runtimeEnv = (key: string): string => process.env[key] || "";

/** Pages that say the same to everyone. The others show what a person has, and no other host learns that. */
const COUNTED = /^\/(public|security|privacy|terms)?$/;

/** The Umami script and the id of this host, or null for a page that is not counted or when the operator set none. */
export function analytics(host: string | null, path: string): { script: string; id: string } | null {
  if (!COUNTED.test(path)) return null;
  const script = runtimeEnv("UMAMI_SCRIPT_URL");
  const id = idOfHost(host) || runtimeEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID");
  return id && URL.canParse(script) && /^https?:$/.test(new URL(script).protocol) ? { script, id } : null;
}

/** `UMAMI_WEBSITE_IDS_BY_HOST` is a JSON object from host names to ids. */
function idOfHost(host: string | null): string | undefined {
  try {
    const ids: unknown = JSON.parse(runtimeEnv("UMAMI_WEBSITE_IDS_BY_HOST"));
    const name = (host ?? "").split(":")[0].toLowerCase().replace(/\.$/, "");
    const id = typeof ids === "object" && ids !== null && Object.hasOwn(ids, name) ? (ids as Record<string, unknown>)[name] : undefined;
    return typeof id === "string" ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Which server a login belongs to. A token goes only to the server that issued
 * it, also when that server answers with a redirect or a sign-in address.
 */

export const DEFAULT_API_URL = "https://lynxprompt.com";
export const LEGACY_DEFAULT_API_URL = "https://lynxprompt.geiser.cloud";

/** Both hosted addresses are one server with the same accounts. */
const HOSTED_ORIGINS = [DEFAULT_API_URL, LEGACY_DEFAULT_API_URL];

/** Whether two http(s) URLs are on the same server. */
export function isSameServer(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    if (![x, y].every((u) => u.protocol === "https:" || u.protocol === "http:")) return false;
    return x.origin === y.origin || (HOSTED_ORIGINS.includes(x.origin) && HOSTED_ORIGINS.includes(y.origin));
  } catch {
    return false;
  }
}

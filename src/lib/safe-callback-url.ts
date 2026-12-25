const BASE = "http://callback.invalid";

/**
 * Where a sign-in may lead, for the page and for the server: a path of this
 * site. Without a wish it is the library, and an odd one leads to the start page.
 * A plain startsWith("/") check lets "/\evil.com" through: URL parsing treats
 * the backslash as a slash, so the browser goes to evil.com.
 * The returned path is checked too: dot-segment removal turns "/.//evil.com"
 * into "//evil.com", which a browser reads as another host.
 */
export function safeCallbackUrl(raw: string | null | undefined, origin = BASE): string {
  if (!raw) return "/library";
  try {
    if (!raw.startsWith("/") && !raw.startsWith(`${origin}/`) && raw !== origin) return "/";
    const url = new URL(raw, origin);
    const out = `${url.pathname}${url.search}${url.hash}`;
    return url.origin === origin && !out.startsWith("//") && new URL(out, origin).origin === origin ? out : "/";
  } catch {
    return "/";
  }
}

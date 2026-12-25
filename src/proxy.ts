import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { analytics } from "@/lib/env";
import errors from "../spec/errors.json";
import v1 from "../spec/v1.json";

const pattern = (path: string) => new RegExp(`^${path.replace(/\/\*$/, "/.*")}$`);
const GONE = v1.gone.paths.map(pattern);

// Its address holds the token of a mail link, so nothing on it may tell the
// address to another server
const CONFIRM_PAGE = /^\/signin\/confirm$/;

// Every address that version 5 serves, besides /api/v2, which answers for
// itself. All others answer 404. A new page comes into this list with its first commit.
const SERVED = [
  /^\/(library|new|public|share|signin|settings|admin|security|privacy|terms)?$/,
  /^\/c\/[\w-]+(\/[\w-]+(\/edit)?)?$/,
  /^\/api\/auth\/(signin|callback)(\/[a-z]+)?$/,
  /^\/api\/auth\/(signout|csrf|session|providers|error|verify-request)$/,
  CONFIRM_PAGE,
  /^\/api\/cli-auth\/revoke$/,
  /^\/api\/health(\/live)?$/,
  // Old addresses of items. `create` was a page of its own
  /^\/blueprints\/(?!create$)[\w-]+$/,
  // Files of `public`
  /^\/(robots\.txt|sitemap\.xml|site\.webmanifest|llms\.txt|\.well-known\/security\.txt)$/,
  /^\/[\w-]+\.(png|svg|ico)$/,
];

// Addresses of 4.x whose page has a new place. Old addresses of items are pages
// of their own, because only who may read an item learns where it is.
const MOVED: [RegExp, string][] = [
  [/^\/dashboard$/, "/library"],
  [/^\/(blueprints|marketplace|templates)$/, "/public"],
  [/^\/(wizard|blueprints\/create|templates\/create)$/, "/new"],
  [/^\/(auth\/signin|login|register)$/, "/signin"],
  [/^\/settings\/.+$/, "/settings"],
  [/^\/docs(\/.*)?$/, "https://geiserx.github.io/LynxPrompt/"],
];

/**
 * Script and styles run only from this server or with the nonce of this
 * response, which Next.js reads from the CSP header of the request. No page
 * has an inline script or a style attribute of its own.
 */
export function buildCSP(nonce: string, { pathname, host }: { pathname: string; host: string | null }): string {
  const development = process.env.NODE_ENV === "development";
  const others: string[] = [];
  const frames: string[] = [];
  const counted = analytics(host, pathname);
  if (counted) others.push(new URL(counted.script).origin);
  if (pathname === "/signin" && /^(true|1)$/.test(process.env.ENABLE_TURNSTILE ?? "")) {
    others.push("https://challenges.cloudflare.com");
    frames.push("https://challenges.cloudflare.com");
  }
  return [
    "default-src 'self'",
    // React's dev build uses eval for stack traces, and its overlay writes styles
    `script-src ${["'self'", `'nonce-${nonce}'`, ...others, ...(development ? ["'unsafe-eval'"] : [])].join(" ")}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self'",
    "font-src 'self'",
    `connect-src ${["'self'", ...others].join(" ")}`,
    `frame-src ${frames.join(" ") || "'none'"}`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}

function addSecurityHeaders(response: NextResponse, csp: string, pathname: string): NextResponse {
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  // Other sites do not learn the address of an item. `no-referrer` would also
  // take the `Origin` from the forms that the server checks. The token in the
  // address of the confirm page does not go to this server's own logs either.
  response.headers.set("Referrer-Policy", CONFIRM_PAGE.test(pathname) ? "strict-origin" : "same-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  response.headers.set("Content-Security-Policy", csp);
  if (process.env.NODE_ENV === "production") {
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
  }
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // The nonce goes to the render on the request headers: Next.js takes it from
  // the CSP header for its own scripts, and the pages read x-nonce.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const ownOnly = CONFIRM_PAGE.test(pathname);
  const csp = buildCSP(nonce, { pathname, host: request.headers.get("host") });
  // A nonce lets a script of any server run. A second policy has to allow it too, and this one knows no nonce
  const sent = ownOnly ? `${csp}, script-src 'self' 'unsafe-inline' 'unsafe-eval'` : csp;

  // Clients of 4.x, before any credential is read
  if (GONE.some((path) => path.test(pathname))) {
    return addSecurityHeaders(NextResponse.json(v1.gone.body, { status: v1.gone.status, headers: v1.gone.headers }), csp, pathname);
  }
  const moved = MOVED.find(([path]) => path.test(pathname));
  if (moved) {
    const to = new URL(moved[1], request.url);
    // What the old address asked for goes along, but not to another server
    if (moved[1].startsWith("/")) to.search = request.nextUrl.search;
    return addSecurityHeaders(NextResponse.redirect(to, 307), csp, pathname);
  }
  const served = SERVED.some((path) => path.test(pathname));
  if (!served && pathname.startsWith("/api/")) {
    return addSecurityHeaders(NextResponse.json(errors.errors.not_found.body, { status: 404, headers: { "Cache-Control": "no-store" } }), csp, pathname);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  // The frame of the pages leaves out the scripts of other servers then
  requestHeaders.set("x-own-only", ownOnly ? "1" : "0");
  const init = { request: { headers: requestHeaders } };
  // No route has this address, so Next.js shows the common 404 page
  return addSecurityHeaders(served ? NextResponse.next(init) : NextResponse.rewrite(new URL("/_nothing/here", request.url), init), sent, pathname);
}

// Next.js holds the whole body of a request that passes here in memory, so
// /api/v2 stays out: it counts an upload while it arrives.
export const config = {
  matcher: ["/((?!_next/static|api/v2(?:/|$)).*)"],
};

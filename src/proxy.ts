import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { runtimeEnv } from "@/lib/feature-flags";
import errors from "../spec/errors.json";
import v1 from "../spec/v1.json";

const pattern = (path: string) => new RegExp(`^${path.replace(/\/\*$/, "/.*")}$`);
const GONE = v1.gone.paths.map(pattern);

// Its address holds the token of a mail link, so nothing on it may tell the
// address to another server
const CONFIRM_PAGE = /^\/signin\/confirm$/;

// Every address that version 5 serves, besides /api/v2, which answers for
// itself. All others answer 404, so no page or route of 4.x that is still in the
// tree can be reached. A new page comes into this list with its first commit.
const SERVED = [
  /^\/api\/auth\/(signin|callback)(\/[a-z]+)?$/,
  /^\/api\/auth\/(signout|csrf|session|providers|error|verify-request)$/,
  CONFIRM_PAGE,
  /^\/api\/cli-auth\/revoke$/,
  /^\/api\/health(\/live)?$/,
  // Old addresses of items. `create` was a page of its own
  /^\/blueprints\/(?!create$)[\w-]+$/,
  // Files of `public`
  /^\/(robots\.txt|site\.webmanifest|\.well-known\/security\.txt)$/,
  /^\/(logos\/(brand|agents)\/)?[\w-]+\.(png|svg|ico)$/,
];

// Content Security Policy - built per request around a fresh nonce.
// script-src carries no 'unsafe-inline': an inline script runs only when it
// carries this request's nonce, which Next.js reads from the request's CSP
// header and puts on its own scripts. That also stops javascript: URLs.
// `ownOnly` leaves out every other server that a page may talk to.
export function buildCSP(nonce: string, ownOnly = false): string {
  const scriptSrc = ["'self'", `'nonce-${nonce}'`];
  // React's dev build uses eval for stack traces; never in production.
  if (process.env.NODE_ENV === "development") scriptSrc.push("'unsafe-eval'");
  const connectSrc = ["'self'"];
  const frameSrc = ["'self'"];

  // Umami analytics
  const umamiUrl = process.env.UMAMI_SCRIPT_URL || "";
  let umamiOrigin = "";
  try { if (umamiUrl) umamiOrigin = new URL(umamiUrl).origin; } catch { /* ignore malformed URL */ }
  if (umamiOrigin && !ownOnly) {
    scriptSrc.push(umamiOrigin);
    connectSrc.push(umamiOrigin);
  }

  // Cloudflare Turnstile
  if (!ownOnly && (process.env.ENABLE_TURNSTILE === "true" || runtimeEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY"))) {
    scriptSrc.push("https://challenges.cloudflare.com");
    connectSrc.push("https://challenges.cloudflare.com");
    frameSrc.push("https://challenges.cloudflare.com");
  }

  // Cloudflare Insights (always include if in production)
  if (process.env.NODE_ENV === "production" && !ownOnly) {
    scriptSrc.push("https://static.cloudflareinsights.com");
    connectSrc.push("https://cloudflareinsights.com");
  }

  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    // Inline style attributes (React style={{}}, Radix, Sonner) cannot carry a nonce.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data:${ownOnly ? "" : " https://avatars.githubusercontent.com https://lh3.googleusercontent.com https://*.gravatar.com https://gravatar.com"}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    `frame-src ${frameSrc.join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

// Security headers
function addSecurityHeaders(response: NextResponse, csp: string): NextResponse {
  // Prevent clickjacking
  response.headers.set("X-Frame-Options", "DENY");

  // Prevent MIME type sniffing
  response.headers.set("X-Content-Type-Options", "nosniff");

  // Referrer policy
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");

  // Permissions policy
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()"
  );

  // Content Security Policy
  response.headers.set("Content-Security-Policy", csp);

  // HSTS (only in production with HTTPS)
  if (process.env.NODE_ENV === "production") {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains; preload"
    );
  }

  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // The nonce goes to the render on the request headers: Next.js takes it from
  // the CSP header for its own scripts, and the root layout reads x-nonce.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const ownOnly = CONFIRM_PAGE.test(pathname);
  const csp = buildCSP(nonce, ownOnly);
  // A nonce lets a script of any server run. A second policy has to allow it too, and this one knows no nonce
  const sent = ownOnly ? `${csp}, script-src 'self' 'unsafe-inline' 'unsafe-eval'` : csp;

  // Clients of 4.x, before any credential is read
  if (GONE.some((path) => path.test(pathname))) {
    return addSecurityHeaders(NextResponse.json(v1.gone.body, { status: v1.gone.status, headers: v1.gone.headers }), csp);
  }
  const served = SERVED.some((path) => path.test(pathname));
  if (!served && pathname.startsWith("/api/")) {
    return addSecurityHeaders(NextResponse.json(errors.errors.not_found.body, { status: 404, headers: { "Cache-Control": "no-store" } }), csp);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  // The root layout leaves out the scripts of other servers then
  requestHeaders.set("x-own-only", ownOnly ? "1" : "0");
  const init = { request: { headers: requestHeaders } };
  // No route has this address, so Next.js shows the common 404 page
  return addSecurityHeaders(served ? NextResponse.next(init) : NextResponse.rewrite(new URL("/_nothing/here", request.url), init), sent);
}

// Next.js holds the whole body of a request that passes here in memory, so
// /api/v2 stays out: it counts an upload while it arrives.
export const config = {
  matcher: ["/((?!_next/static|api/v2(?:/|$)).*)"],
};

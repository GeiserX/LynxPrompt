// @vitest-environment node
import { readdirSync } from "node:fs";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as doesProxyMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import v1 from "../../spec/v1.json";
import { config, proxy } from "@/proxy";

const ORIGIN = "http://localhost:3000";
const ask = (path: string, method = "GET", headers = {}) => proxy(new NextRequest(ORIGIN + path, { method, headers }));
const passes = (path: string) => ask(path).headers.get("x-middleware-next") === "1";
const guarded = (path: string) => doesProxyMatch({ config, nextConfig: {}, url: path });

/** Every page and route of the tree as an address, with a value for each name in it. */
function addresses(): string[] {
  const found: string[] = [];
  for (const file of readdirSync("src/app", { recursive: true, encoding: "utf8" })) {
    if (!/(^|\/)(page\.tsx|route\.ts|robots\.ts|sitemap\.ts)$/.test(file)) continue;
    const path = `/${file}`.replace(/\/(page\.tsx|route\.ts)$/, "").replace("robots.ts", "robots.txt").replace("sitemap.ts", "sitemap.xml");
    found.push(path.replace("[...nextauth]", "session").replace("[[...path]]", "me").replace(/\[\w+\]/g, "abc") || "/");
  }
  return found.sort();
}

describe("the addresses of version 5", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("has these pages and routes, and serves every one", () => {
    expect(addresses()).toEqual([
      "/",
      "/admin",
      "/api/auth/session",
      "/api/cli-auth/revoke",
      "/api/health",
      "/api/health/live",
      "/api/v2/me",
      "/blueprints/abc",
      "/c/abc",
      "/c/abc/abc",
      "/c/abc/abc/edit",
      "/library",
      "/new",
      "/privacy",
      "/public",
      "/robots.txt",
      "/security",
      "/settings",
      "/share",
      "/signin",
      "/signin/confirm",
      "/sitemap.xml",
      "/templates/abc",
      "/terms",
    ]);
    expect(addresses().filter((path) => guarded(path) && !passes(path))).toEqual([]);
  });

  it.each(["/api/uploads/blog/a.png", "/api/user/profile/avatar/abc/a.jpg", "/blog/a.svg", "/users/a.webp"])("keeps %s closed too, though it looks like an image", (path) => {
    expect(guarded(path)).toBe(true);
    expect(ask(path).status === 404 || ask(path).headers.has("x-middleware-rewrite")).toBe(true);
  });

  it.each(["/api/auth/signin/email", "/api/auth/callback/github", "/api/auth/csrf", "/lynx-mark.png", "/favicon.svg", "/favicon.ico", "/.well-known/security.txt"])("serves %s", (path) => {
    expect(passes(path)).toBe(true);
  });

  it("answers 404 in the form of the API below /api, and with the common page elsewhere", async () => {
    const api = ask("/api/teams", "POST");
    expect([api.status, await api.json()]).toEqual([404, { error: "not_found", message: "Not found." }]);
    expect(ask("/blog").headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/_nothing/here`);
  });

  it.each([
    ["/dashboard", "/library"], ["/blueprints", "/public"], ["/marketplace?q=a", "/public?q=a"], ["/templates", "/public"],
    ["/wizard", "/new"], ["/blueprints/create", "/new"], ["/login?callbackUrl=%2Fnew", "/signin?callbackUrl=%2Fnew"], ["/register", "/signin"],
    ["/auth/signin", "/signin"], ["/settings/billing", "/settings"],
  ])("leads %s to %s", (from, to) => {
    const answer = ask(from);
    expect([guarded(from), answer.status, answer.headers.get("Location")]).toEqual([true, 307, ORIGIN + to]);
  });

  it("asks for HTTPS for this host only", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(ask("/").headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
  });

  it("leads the old docs to their site, without what the address asked for", () => {
    for (const path of ["/docs", "/docs/api/a?token=b"]) expect(ask(path).headers.get("Location")).toBe("https://geiserx.github.io/LynxPrompt/");
  });

  it.each(["/api/auth/_log", "/_next/image"])("does not serve %s", (path) => {
    expect(guarded(path)).toBe(true);
    expect(passes(path)).toBe(false);
  });

  it("lets the page of a mail link talk to this server only", () => {
    for (const [name, value] of [["NODE_ENV", "production"], ["UMAMI_SCRIPT_URL", "https://numbers.example.com/script.js"], ["NEXT_PUBLIC_UMAMI_WEBSITE_ID", "a"], ["ENABLE_TURNSTILE", "true"]]) vi.stubEnv(name, value);
    const policy = (path: string) => ask(path).headers.get("Content-Security-Policy")!;
    expect(policy("/")).toContain("connect-src 'self' https://numbers.example.com;");
    expect(policy("/signin")).toContain("https://challenges.cloudflare.com");
    expect(policy("/signin/confirm?token=t&email=a")).not.toContain("https:");
    // The second policy knows no nonce, so no script from elsewhere passes both
    const scripts = (path: string) => policy(path).split(", ").map((one) => /script-src [^;]*/.exec(one)![0]);
    expect(scripts("/signin/confirm")).toEqual([expect.stringMatching(/^script-src 'self' 'nonce-[^']+'$/), "script-src 'self' 'unsafe-inline' 'unsafe-eval'"]);
    expect(scripts("/blueprints/abc")).toHaveLength(1);
  });

  it("leaves /api/v2 to its own handler, which reads a body while it arrives", () => {
    expect(guarded("/api/v2/items")).toBe(false);
    expect(guarded("/api/v2")).toBe(false);
    expect(guarded("/api/v20")).toBe(true);
  });

  it.each(["/blueprints/abc", "/blog", "/dashboard", "/docs/a", "/api/teams", "/api/v1/user"])("sends the security headers with %s", (path) => {
    const { headers } = ask(path);
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    // The address of the confirm page holds a token. `no-referrer` would take the Origin from its form
    expect(headers.get("Referrer-Policy")).toBe("same-origin");
    expect(ask("/signin/confirm?token=t&email=e").headers.get("Referrer-Policy")).toBe("strict-origin");
  });
});

describe("v1.json: what is gone", () => {
  const paths = v1.gone.paths.flatMap((path) => (path.endsWith("/*") ? [path.replace("*", "a"), path.replace("*", "a/b.png")] : [path]));
  it.each(paths)("%s says so for every method, with or without a credential", async (path) => {
    expect(guarded(path)).toBe(true);
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      for (const headers of [{}, { authorization: "Bearer something" }]) {
        const answer = ask(path, method, headers);
        expect(answer.status).toBe(v1.gone.status);
        for (const [name, value] of Object.entries(v1.gone.headers)) expect(answer.headers.get(name)).toBe(value);
        expect(await answer.json()).toEqual(v1.gone.body);
      }
    }
  });
});

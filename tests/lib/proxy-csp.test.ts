import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

// The CSP must not allow inline script by default: only scripts that carry
// this response's nonce run, so an injected <script> or a javascript: URL
// does nothing. Next.js reads the nonce from the forwarded request headers.

function pageRequest(path = "/blueprints/abc") {
  return new NextRequest(`https://lynxprompt.com${path}`, {
    headers: { "x-forwarded-for": "198.51.100.7" },
  });
}

function directive(csp: string, name: string): string[] {
  const part = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `));
  return part ? part.split(/\s+/).slice(1) : [];
}

/** The nonce as Next.js finds it, in the policy that goes on to the page. */
const nonceOf = (response: Response) => /'nonce-([^']+)'/.exec(response.headers.get("x-middleware-request-content-security-policy") ?? "")?.[1];

async function loadProxy() {
  vi.resetModules();
  return (await import("@/proxy")).proxy;
}

describe("proxy Content-Security-Policy", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("drops 'unsafe-inline' from script-src and allows only this response's nonce", async () => {
    const proxy = await loadProxy();
    const res = proxy(pageRequest());
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    const scriptSrc = directive(csp, "script-src");

    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");

    const nonce = nonceOf(res);
    expect(nonce).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
    expect(scriptSrc).toContain(`'nonce-${nonce}'`);
  });

  it("forwards the same policy to the render so Next.js nonces its own scripts", async () => {
    const proxy = await loadProxy();
    const res = proxy(pageRequest("/no-such-page"));
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(
      res.headers.get("Content-Security-Policy"),
    );
  });

  it("uses a fresh nonce on every request", async () => {
    const proxy = await loadProxy();
    const a = nonceOf(proxy(pageRequest()));
    const b = nonceOf(proxy(pageRequest()));
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it("lets the open pages ask the counter without a script of it, and the check for persons at the sign-in only", async () => {
    vi.stubEnv("UMAMI_SCRIPT_URL", "https://stats.example.org/script.js");
    vi.stubEnv("ENABLE_TURNSTILE", "true");
    const proxy = await loadProxy();
    vi.stubEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID", "an-id");
    const outside = (path: string) => {
      const csp = proxy(pageRequest(path)).headers.get("Content-Security-Policy") ?? "";
      return ["script-src", "connect-src", "frame-src"].map((name) => directive(csp, name).filter((source) => source.startsWith("https:")));
    };
    const [stats, person] = ["https://stats.example.org", "https://challenges.cloudflare.com"];
    for (const path of ["/", "/public", "/security", "/privacy", "/terms"]) expect(outside(path), path).toEqual([[], [stats], []]);
    expect(outside("/signin")).toEqual([[person], [person], [person]]);
    // Nobody else learns the address of a page that shows what somebody has
    for (const path of ["/library", "/new", "/c/abc", "/c/abc/abc", "/c/abc/abc/edit", "/share", "/settings", "/admin"]) expect(outside(path), path).toEqual([[], [], []]);
  });

  it("allows no style, picture, object or frame from elsewhere", async () => {
    const csp = (await loadProxy())(pageRequest()).headers.get("Content-Security-Policy") ?? "";
    expect(directive(csp, "style-src")).toEqual(["'self'", expect.stringMatching(/^'nonce-/)]);
    expect(directive(csp, "img-src")).toEqual(["'self'"]);
    for (const name of ["object-src", "frame-src", "frame-ancestors", "base-uri"]) expect(directive(csp, name), name).toEqual(["'none'"]);
  });

  it("allows eval only in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const proxy = await loadProxy();
    const csp = proxy(pageRequest()).headers.get("Content-Security-Policy") ?? "";
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-inline'");
  });
});

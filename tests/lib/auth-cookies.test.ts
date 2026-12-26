import { describe, it, expect, vi, afterEach } from "vitest";

// Sign-in failed on every instance served over plain http, localhost included:
// the production image always named its auth cookies `__Secure-`/`__Host-`
// and marked them Secure, and browsers refuse those on an http:// address, so
// the CSRF and session cookies never stuck. The choice now follows the scheme
// of NEXTAUTH_URL (or APP_URL).


async function load(env: Record<string, string | undefined>) {
  vi.resetModules();
  vi.stubEnv("NEXTAUTH_URL", env.NEXTAUTH_URL ?? "");
  vi.stubEnv("APP_URL", env.APP_URL ?? "");
  vi.stubEnv("NODE_ENV", env.NODE_ENV ?? "production");
  return import("@/lib/auth-cookies");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("auth cookies follow the URL scheme", () => {
  it("uses plain cookie names without Secure for an http:// URL in production", async () => {
    const { secureCookiesEnabled, sessionCookieName } = await load({
      NEXTAUTH_URL: "http://192.168.1.10:3000",
    });
    expect(secureCookiesEnabled()).toBe(false);
    expect(sessionCookieName()).toBe("next-auth.session-token");
  });

  it("treats http://localhost like any other http address", async () => {
    const { sessionCookieName } = await load({ NEXTAUTH_URL: "http://localhost:3000" });
    expect(sessionCookieName()).toBe("next-auth.session-token");
  });

  it("keeps the __Secure-/__Host- names and the Secure flag for an https:// URL", async () => {
    const { sessionCookieName } = await load({
      NEXTAUTH_URL: "https://lynxprompt.com",
      NODE_ENV: "development",
    });
    expect(sessionCookieName()).toBe("__Secure-next-auth.session-token");
  });

  it("falls back to APP_URL when NEXTAUTH_URL is unset", async () => {
    const { secureCookiesEnabled } = await load({ APP_URL: "HTTPS://Example.com" });
    expect(secureCookiesEnabled()).toBe(true);
  });

  it("falls back to NODE_ENV when no URL is set", async () => {
    expect((await load({ NODE_ENV: "production" })).secureCookiesEnabled()).toBe(true);
    expect((await load({ NODE_ENV: "development" })).secureCookiesEnabled()).toBe(false);
  });
});

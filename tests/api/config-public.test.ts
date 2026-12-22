import { describe, it, expect, vi, beforeEach } from "vitest";

describe("GET /api/config/public", () => {
  it("uses a website ID configured for the incoming host", async () => {
    vi.stubEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID", "primary-id");
    vi.stubEnv("UMAMI_WEBSITE_IDS_BY_HOST", '{"api.example":"api-id"}');
    const { GET } = await import("@/app/api/config/public/route");
    const request = new Request("https://api.example/api/config/public", {
      headers: { host: "API.example:443" },
    });
    expect((await (await GET(request)).json()).umamiWebsiteId).toBe("api-id");
  });

  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it("should return feature flags with turnstile and umami keys", async () => {
    vi.stubEnv("ENABLE_EMAIL_AUTH", "true");
    vi.stubEnv("APP_NAME", "LynxPrompt");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "test-site-key");
    vi.stubEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID", "test-umami-id");

    vi.resetModules();
    const { GET } = await import("@/app/api/config/public/route");
    const response = await GET(new Request("https://lynxprompt.example/api/config/public"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.turnstileSiteKey).toBe("test-site-key");
    expect(body.umamiWebsiteId).toBe("test-umami-id");
    expect(body.enableEmailAuth).toBe(true);
    expect(body.appName).toBe("LynxPrompt");
  });

  it("should return null for unset turnstile and umami keys", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/config/public/route");
    const response = await GET(new Request("https://lynxprompt.example/api/config/public"));
    const body = await response.json();

    expect(body.turnstileSiteKey).toBeNull();
    expect(body.umamiWebsiteId).toBeNull();
  });

  it("returns exactly the public configuration keys", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/config/public/route");
    const response = await GET(new Request("https://lynxprompt.example/api/config/public"));
    const body = await response.json();

    const expectedKeys = [
      "turnstileSiteKey",
      "umamiWebsiteId",
      "enableGithubOAuth",
      "enableGoogleOAuth",
      "enableEmailAuth",
      "enablePasskeys",
      "enableTurnstile",
      "enableSSO",
      "enableUserRegistration",
      "enableBlog",
      "enableSupportForum",
      "enableFederation",
      "federationRegistryUrl",
      "appName",
      "appUrl",
      "appLogoUrl",
      "statusPageUrl",
    ];

    expect(Object.keys(body).sort()).toEqual(expectedKeys.sort());
  });
});

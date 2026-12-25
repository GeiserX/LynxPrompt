import { defineConfig } from "@playwright/test";

// The journeys through the website. See tests/web/site.ts for the server.
export default defineConfig({
  testDir: "tests/web",
  testMatch: "*.e2e.ts",
  outputDir: "test-results",
  globalSetup: "./tests/web/site.ts",
  // One server with one database
  workers: 1,
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${process.env.SITE_PORT ?? 3000}`,
    colorScheme: "dark",
    locale: "en-GB",
    trace: "retain-on-failure",
    launchOptions: process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {},
  },
});

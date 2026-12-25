import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // AGENTS.md is written by people: `next dev` adds nothing to it
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The head is complete when the page arrives, and an item that is not there answers 404
  htmlLimitedBots: /.*/,

  // For what does not pass src/proxy.ts, such as redirects and the files of the build
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "X-Content-Type-Options", value: "nosniff" }] }];
  },

  // Addresses of 4.x whose page has a new place. Old addresses of items are pages
  // of their own, because only who may read an item learns where it is.
  async redirects() {
    const lead = (destination: string, ...sources: string[]) => sources.map((source) => ({ source, destination, permanent: false }));
    return [
      ...lead("/library", "/dashboard"),
      ...lead("/public", "/blueprints", "/marketplace", "/templates"),
      ...lead("/new", "/wizard", "/blueprints/create", "/templates/create"),
      ...lead("/signin", "/auth/signin", "/login", "/register"),
      ...lead("/settings", "/settings/:rest+"),
      ...lead("https://geiserx.github.io/LynxPrompt/", "/docs", "/docs/:rest+"),
    ];
  },
};

export default nextConfig;

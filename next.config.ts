import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // The server fetches no image and works on none: a browser loads each one as it is
  images: { unoptimized: true },
  poweredByHeader: false,
  // AGENTS.md is written by people: `next dev` adds nothing to it
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The head is complete when the page arrives, and an item that is not there answers 404
  htmlLimitedBots: /.*/,

  // For what does not pass src/proxy.ts, such as the files of the build
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "X-Content-Type-Options", value: "nosniff" }] }];
  },
};

export default nextConfig;

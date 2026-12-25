import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Enable React strict mode for highlighting potential problems
  reactStrictMode: true,

  // Temporarily ignore TypeScript errors during build (stale .next types issue)
  typescript: {
    ignoreBuildErrors: false,
  },

  // Enable standalone output for Docker production builds
  output: "standalone",

  // The server fetches no image and works on none: a browser loads each one as it is
  images: { unoptimized: true },

  // Experimental features
  experimental: {
    // Enable server actions
    serverActions: {
      bodySizeLimit: "2mb",
    },
    // Optimize imports for large icon/component libraries (faster builds)
    optimizePackageImports: [
      "lucide-react",
      "@radix-ui/react-accordion",
      "@radix-ui/react-alert-dialog",
      "@radix-ui/react-checkbox",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-label",
      "@radix-ui/react-popover",
      "@radix-ui/react-progress",
      "@radix-ui/react-radio-group",
      "@radix-ui/react-select",
      "@radix-ui/react-separator",
      "@radix-ui/react-slot",
      "@radix-ui/react-switch",
      "@radix-ui/react-tabs",
      "@radix-ui/react-toast",
      "@radix-ui/react-tooltip",
    ],
  },

  // Security: Disable x-powered-by header
  poweredByHeader: false,

  async redirects() {
    return [
      { source: "/templates", destination: "/blueprints", permanent: true },
      { source: "/pricing", destination: "/", permanent: true },
      { source: "/changelog", destination: "/blog", permanent: true },
      { source: "/marketplace", destination: "/blueprints", permanent: true },
      { source: "/login", destination: "/auth/signin", permanent: true },
      { source: "/register", destination: "/auth/signin", permanent: true },
      { source: "/docs/platforms/aider", destination: "/docs/platforms", permanent: true },
      { source: "/docs/platforms/continue", destination: "/docs/platforms", permanent: true },
      { source: "/docs/integrations", destination: "/docs", permanent: true },
      { source: "/docs/teams", destination: "/docs", permanent: true },
      { source: "/docs/ai-features/:path*", destination: "/docs", permanent: true },
    ];
  },

  // Security: Additional headers (backup for middleware)
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-DNS-Prefetch-Control", value: "on" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;

import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    exclude: [...configDefaults.exclude, "**/.next/**"],
    setupFiles: ["./tests/setup.ts"],
    include: ["**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: [
        "src/lib/**/*.ts",
      ],
      exclude: [
        "node_modules/",
        "tests/",
        "**/*.d.ts",
        "**/*.config.*",
        "**/types/**",
        "packages/**",
        "src/lib/db-app.ts",
        "src/lib/db-blog.ts",
        "src/lib/db-support.ts",
        "src/lib/db-users.ts",
      ],
    },
  },
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "./src") },
      // lynxp wizard imports the built shared options, which the test job does not build
      {
        find: /^(?:\.\.\/)+packages\/shared\/dist\/wizard\/index\.js$/,
        replacement: path.resolve(__dirname, "./packages/shared/src/wizard/index.ts"),
      },
    ],
  },
});

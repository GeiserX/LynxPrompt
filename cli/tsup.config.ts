import { copyFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync("./package.json", "utf8"));

const shared = {
  format: ["esm" as const],
  target: "node22",
  minify: true,
  splitting: false,
  // Nothing is installed with the package: what it needs is in its two files
  noExternal: [/.*/],
  define: { "process.env.LYNXP_VERSION": JSON.stringify(version) },
  // packages/core lies outside of this folder and finds no node_modules above it
  esbuildOptions: (options: { alias?: Record<string, string>; legalComments?: string }) => {
    // This build of yaml is made of modules, so only the used part of it is taken
    options.alias = { yaml: resolve("node_modules/yaml/browser/index.js") };
    options.legalComments = "none";
  },
};

export default defineConfig([
  { ...shared, entry: { index: "src/index.ts" }, banner: { js: "#!/usr/bin/env node" }, clean: true,
    // The licence of the one package that is bundled asks for its notice
    onSuccess: async () => copyFileSync("node_modules/yaml/LICENSE", "dist/yaml.LICENSE"),
  },
  // The shared client, for the editor extension and the GitHub Action
  { ...shared, entry: { client: "../packages/client/src/index.ts" }, dts: true },
]);

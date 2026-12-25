// Must stay first: it has to run before eslint-config-next loads the plugins.
import "./tools/eslint-minimatch-compat.cjs";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      // Each page is a document of its own, and no picture needs another size
      "@next/next/no-html-link-for-pages": "off",
      "@next/next/no-location-assign-relative-destination": "off",
      "@next/next/no-img-element": "off",
    },
  },
  {
    // A page on the server renders once for each request, so it may read the clock
    files: ["src/app/**/page.tsx"],
    rules: { "react-hooks/purity": "off" },
  },
];

export default eslintConfig;

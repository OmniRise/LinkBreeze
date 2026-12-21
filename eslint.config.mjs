import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { configs as nodeSecurity } from "eslint-plugin-node-security";
import { configs as drizzleSecurity } from "eslint-plugin-drizzle-security";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Node.js security (child_process, fs paths, crypto, zip slip, SSRF) and
  // raw SQL built from strings in Drizzle's sql`` / sql.raw(), for the app
  // code only: scripts/ and e2e/ are local tooling and test fixtures.
  { ...nodeSecurity.recommended, files: ["src/**/*.{ts,tsx}"] },
  { ...drizzleSecurity.recommended, files: ["src/**/*.{ts,tsx}"] },
  // .cjs files can only use CommonJS require() — the TS import rule
  // does not apply to them.
  {
    files: ["**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-*/**", // P13 acceptance builds (A/B) live beside .next
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Test output
    "test-results/**",
    "playwright-report/**",
    // Design package: reference boards, not production code
    "design/**",
    // Generated from frontend-handoff/openapi.json (npm run api:types)
    "src/api/generated/**",
  ]),
]);

export default eslintConfig;

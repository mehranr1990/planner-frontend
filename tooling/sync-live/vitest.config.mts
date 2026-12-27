import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Explicit only (never part of `npm test`): needs the real Backend started by server.mjs. See README in server.mjs.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: {
    root: fileURLToPath(new URL("../..", import.meta.url)),
    environment: "node",
    include: ["tooling/sync-live/**/*.live.ts"],
    env: { TZ: "Asia/Tehran" },
    fileParallelism: false,
    testTimeout: 150_000,
    hookTimeout: 120_000,
  },
});

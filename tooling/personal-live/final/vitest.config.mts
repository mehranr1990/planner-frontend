import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../../../src', import.meta.url)) } },
  test: { environment: 'node', include: ['tooling/personal-live/final/acceptance.live.test.ts'], testTimeout: 1_800_000, fileParallelism: false },
});

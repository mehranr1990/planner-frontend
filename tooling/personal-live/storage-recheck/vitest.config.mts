import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
export default defineConfig({resolve:{alias:{'@':fileURLToPath(new URL('../../../src',import.meta.url))}},test:{environment:'node',include:['tooling/personal-live/storage-recheck/storage.live.test.ts'],testTimeout:360000,fileParallelism:false}});

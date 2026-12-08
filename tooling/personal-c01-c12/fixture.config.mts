import {defineConfig} from "vitest/config";
import react from "@vitejs/plugin-react";
import {fileURLToPath} from "node:url";
export default defineConfig({plugins:[react()],resolve:{alias:{"@":fileURLToPath(new URL("../../src",import.meta.url))}},test:{environment:"jsdom",setupFiles:["./src/test/setup.ts"],env:{TZ:"Asia/Tehran"},include:["tooling/personal-c01-c12/render-fixtures.test.tsx"],maxWorkers:1}});

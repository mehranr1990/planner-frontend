import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { spawnSync } from "node:child_process";

// Reuse the previously owner-authorized QA environment without displaying credentials.
if (existsSync(".env.live.local")) {
  const values = parseEnv(readFileSync(".env.live.local", "utf8"));
  for (const key of ["API_LIVE_EMAIL", "API_LIVE_PASSWORD"]) process.env[key] ??= values[key];
}
process.env.API_LIVE_ORIGIN = "https://planexa.ir:8443";
process.env.API_LIVE_TRUSTED_ORIGIN = "https://planexa.ir:8443";
process.env.TZ = "Asia/Tehran";
process.env.PERSONAL_LIVE_PHASE = process.argv[2] ?? "verify";
const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "tooling/personal-live/vitest.config.mts"], { stdio: "inherit", env: process.env });
process.exitCode = result.status ?? 1;

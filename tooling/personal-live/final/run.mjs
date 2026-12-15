import fs from 'node:fs';
import { parseEnv } from 'node:util';
import { spawnSync } from 'node:child_process';
const values = fs.existsSync('.env.live.local') ? parseEnv(fs.readFileSync('.env.live.local', 'utf8')) : {};
for (const key of ['API_LIVE_EMAIL', 'API_LIVE_PASSWORD', 'API_LIVE_SECOND_EMAIL', 'API_LIVE_SECOND_PASSWORD']) {
  if (!process.env[key] && values[key]) process.env[key] = values[key];
}
process.env.TZ = 'Asia/Tehran';
const phaseFile = 'test-results/personal-final-live/phase.txt';
if (!process.env.PERSONAL_FINAL_PHASE && fs.existsSync(phaseFile)) process.env.PERSONAL_FINAL_PHASE = fs.readFileSync(phaseFile, 'utf8').trim();
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'tooling/personal-live/final/vitest.config.mts'], { stdio: 'inherit', env: process.env });
process.exitCode = result.status ?? 1;

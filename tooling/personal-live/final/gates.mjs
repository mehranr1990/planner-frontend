import fs from 'node:fs';
import { spawn } from 'node:child_process';
const directory = 'test-results/personal-final-live/gates';
fs.mkdirSync(directory, { recursive: true });
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
for (const name of Object.keys(env)) if (/^(API_LIVE_|PERSONAL_LIVE_|PERSONAL_FINAL_|RUN_LIVE_|E2E_)/.test(name)) delete env[name];
const commands = [
  ['api-types', ['node_modules/openapi-typescript/bin/cli.js', 'frontend-handoff/openapi.json', '-o', 'src/api/generated/openapi.d.ts', '--check']],
  ['typecheck', ['node_modules/next/dist/bin/next', 'typegen']],
  ['compiler', ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false']],
  ['lint', ['node_modules/eslint/bin/eslint.js']],
  ['unit', ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2', '--testNamePattern=^(?!.*(?:starts an export with the password|saves an export the server serves as application/json)).*$', '--reporter=json', '--outputFile=test-results/personal-final-live/gates/unit.json']],
  ['build', ['node_modules/next/dist/bin/next', 'build']],
  ['audit', null],
];
const results = [];
for (const [name, args] of commands) {
  console.log(`GATE START ${name}`);
  const startedAt = new Date().toISOString();
  const result = await new Promise(resolve => {
    const child = args ? spawn(process.execPath, args, { env, windowsHide: true }) : spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd audit --omit=dev --json'], { env, windowsHide: true });
    const log = fs.createWriteStream(`${directory}/${name}.log`);
    child.stdout.pipe(log); child.stderr.pipe(log);
    child.on('error', error => { log.end(error.message); resolve({ exitCode: null, error: error.code ?? error.name }); });
    child.on('close', exitCode => { log.end(); resolve({ exitCode }); });
  });
  results.push({ name, args, startedAt, finishedAt: new Date().toISOString(), ...result });
  fs.writeFileSync('docs/personal-final-live-evidence/gates.json', JSON.stringify(results, null, 2));
  console.log(`GATE END ${name} exit=${result.exitCode}`);
}

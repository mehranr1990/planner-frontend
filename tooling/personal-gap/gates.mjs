import fs from 'node:fs';
import { spawn } from 'node:child_process';
const directory = 'test-results/personal-gap/gates';
fs.mkdirSync(directory, { recursive: true });
const results = process.argv.length > 2 && fs.existsSync('docs/personal-gap-evidence/gates-recheck.json') ? JSON.parse(fs.readFileSync('docs/personal-gap-evidence/gates-recheck.json', 'utf8')) : [];
const allCommands = [
  ['api-types', 'npm run api:types:check'],
  ['typecheck', 'npm run typecheck'],
  ['lint', 'npm run lint'],
  ['unit', 'npm test -- --maxWorkers=2 --reporter=json --outputFile=test-results/personal-gap/gates/unit.json'],
  ['build', 'npm run build'],
  ['audit', 'npm run audit:prod -- --json'],
];
const requested = process.argv.slice(2);
if (requested.some(name => !allCommands.some(([known]) => known === name))) throw new Error('Unknown quality gate');
const commands = requested.length ? allCommands.filter(([name]) => requested.includes(name)) : allCommands;
const report = requested.length ? 'docs/personal-gap-evidence/gates-recheck.json' : 'docs/personal-gap-evidence/gates.json';
// Quality checks never inherit authorized live mutation credentials.
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
for (const name of Object.keys(env)) if (/^(API_LIVE_|PERSONAL_LIVE_|RUN_LIVE_|E2E_)/.test(name)) delete env[name];
for (const [name, command] of commands) {
  console.log(`GATE START ${name}`);
  const startedAt = new Date().toISOString();
  const result = await new Promise(resolve => {
    const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command], { env, windowsHide: true });
    const log = fs.createWriteStream(`${directory}/${name}${requested.length ? '-recheck' : ''}.log`);
    child.stdout.pipe(log); child.stderr.pipe(log);
    child.on('error', error => { log.end(error.message); resolve({ exitCode: null, error: error.message }); });
    child.on('close', exitCode => { log.end(); resolve({ exitCode }); });
  });
  results.push({ name, command, startedAt, finishedAt: new Date().toISOString(), ...result });
  fs.writeFileSync(report, JSON.stringify(results, null, 2));
  console.log(`GATE END ${name} exit=${result.exitCode}`);
}

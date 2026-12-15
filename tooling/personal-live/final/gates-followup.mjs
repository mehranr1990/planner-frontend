import fs from 'node:fs';
import { spawn } from 'node:child_process';
const directory = 'test-results/personal-final-live/gates';
const report = 'docs/personal-final-live-evidence/gates-recheck.json';
const results = JSON.parse(fs.readFileSync(report, 'utf8'));
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
for (const name of Object.keys(env)) if (/^(API_LIVE_|PERSONAL_LIVE_|PERSONAL_FINAL_|RUN_LIVE_|E2E_)/.test(name)) delete env[name];
for (const [name, args] of [
  ['compiler', ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false']],
  ['lint', ['node_modules/eslint/bin/eslint.js']],
  ['build', ['node_modules/next/dist/bin/next', 'build']],
]) {
  console.log(`FOLLOWUP START ${name}`);
  const startedAt = new Date().toISOString();
  const attempt = results.filter(r => r.name === name).length + 1;
  const logFile = `${directory}/${name}-followup-${attempt}.log`;
  const exitCode = await new Promise(resolve => {
    const child = spawn(process.execPath, args, { env, windowsHide: true });
    const output = fs.createWriteStream(logFile);
    child.stdout.pipe(output); child.stderr.pipe(output);
    child.on('close', code => { output.end(); resolve(code); });
  });
  results.push({ name, args, logFile, startedAt, finishedAt: new Date().toISOString(), exitCode, reason: 'Final Finance/Insights copy corrections and verification tooling follow-up; source scope unchanged' });
  fs.writeFileSync(report, JSON.stringify(results, null, 2));
  console.log(`FOLLOWUP END ${name} exit=${exitCode}`);
}
const full = JSON.parse(fs.readFileSync(`${directory}/unit.json`, 'utf8'));
const files = new Map(full.testResults.map(f => [f.name, f]));
const followupFiles = [];
for (const name of ['finance-recheck', 'insights-recheck', 'ledger-date-recheck-2']) {
  const path = `test-results/personal-final-live/${name}.json`;
  if (!fs.existsSync(path)) continue;
  const followup = JSON.parse(fs.readFileSync(path, 'utf8'));
  for (const file of followup.testResults) { files.set(file.name, file); followupFiles.push(file.name); }
}
const tests = [...files.values()].flatMap(f => f.assertionResults);
fs.writeFileSync('docs/personal-final-live-evidence/unit-reconciled.json', JSON.stringify({ passed: tests.filter(t => t.status === 'passed').length, failed: tests.filter(t => t.status === 'failed').length, skipped: tests.filter(t => ['pending', 'skipped', 'todo', 'disabled'].includes(t.status)).length, files: files.size, wholeFileFollowup: [...new Set(followupFiles)], method: 'Full checkpoint plus latest whole-file Finance/Insights/transport/message follow-ups, replacing overlaps rather than adding counts' }, null, 2));

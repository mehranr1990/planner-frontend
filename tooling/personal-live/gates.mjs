import fs from "node:fs";
import { spawn } from "node:child_process";
const directory = "test-results/personal-live/gates";
fs.mkdirSync(directory, { recursive: true });
const results = [];
const commands = [
  ["api-types", "npm run api:types:check"],
  ["typecheck", "npm run typecheck"],
  ["lint", "npm run lint"],
  ["unit", "npm test -- --maxWorkers=2 --reporter=json --outputFile=test-results/personal-live/gates/unit.json"],
  ["build", "npm run build"],
  ["audit", "npm run audit:prod -- --json"],
];
for (const [name, command] of commands) {
  const startedAt = new Date().toISOString();
  console.log(`GATE START ${name}`);
  const result = await new Promise(resolve => {
    const child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command], { env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, windowsHide: true });
    const log = fs.createWriteStream(`${directory}/${name}.log`);
    child.stdout.pipe(log); child.stderr.pipe(log);
    child.on("error", error => { log.end(error.message); resolve({ exitCode: null, error: error.message }); });
    child.on("close", exitCode => { log.end(); resolve({ exitCode }); });
  });
  results.push({ name, command, startedAt, finishedAt: new Date().toISOString(), ...result });
  fs.writeFileSync("docs/personal-live-evidence/gates.json", JSON.stringify(results, null, 2));
  console.log(`GATE END ${name} exit=${result.exitCode}`);
}

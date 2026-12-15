import fs from "node:fs";
import { spawn } from "node:child_process";
const directory = "test-results/personal-live/gates";
const results = [];
for (const [name, command] of [["final-typecheck", "npm run typecheck"], ["final-lint", "npm run lint"], ["final-build", "npm run build"]]) {
  console.log(`GATE START ${name}`);
  const startedAt = new Date().toISOString();
  const exitCode = await new Promise(resolve => {
    const child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command], { env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, windowsHide: true });
    const output = fs.createWriteStream(`${directory}/${name}.log`);
    child.stdout.pipe(output); child.stderr.pipe(output);
    child.on("close", code => { output.end(); resolve(code); });
  });
  results.push({ name, command, startedAt, finishedAt: new Date().toISOString(), exitCode });
  fs.writeFileSync("docs/personal-live-evidence/gates-final.json", JSON.stringify(results, null, 2));
  console.log(`GATE END ${name} exit=${exitCode}`);
}

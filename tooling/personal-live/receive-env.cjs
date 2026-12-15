(async () => {
const net = await import("node:net");
const { spawn } = await import("node:child_process");
const readline = await import("node:readline");
const keys = ["API_LIVE_EMAIL", "API_LIVE_PASSWORD", "API_LIVE_SECOND_EMAIL", "API_LIVE_SECOND_PASSWORD"];
const address = "\\\\.\\pipe\\planexa-personal-qa-env";
let ready = false;
const server = net.createServer(socket => {
  let data = "";
  socket.setEncoding("utf8");
  socket.on("data", chunk => {
    data += chunk;
    if (!data.includes("\n")) return;
    try {
      const received = JSON.parse(data.split("\n")[0]);
      if (!keys.every(key => typeof received[key] === "string" && received[key])) throw Error("Missing environment variable");
      for (const key of keys) process.env[key] = received[key];
      ready = true;
      socket.end("Environment received in memory.\n");
      console.log("QA_ENV_READY (4 variables; values withheld)");
    } catch { socket.end("Environment handoff failed; values withheld.\n"); }
    data = "";
  });
});
server.listen(address, () => console.log("QA_ENV_HANDOFF_WAITING"));
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let browser;
input.on("line", line => {
  if (!ready) return console.log("QA_ENV_NOT_YET_VISIBLE");
  if (line === "run" || /^run (?:register|finish)$/.test(line)) {
    const child = spawn(process.execPath, ["tooling/personal-live/run.mjs", ...(line.startsWith("run ") ? [line.slice(4)] : [])], { env: process.env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", code => console.log(`RUN_EXIT ${code}`));
  } else if (line === "browser") {
    browser = spawn(process.execPath, ["tooling/personal-live/browser.cjs"], { env: { ...process.env, PERSONAL_BROWSER_EVIDENCE: "browser-resume-2026-12-03" }, stdio: ["pipe", "inherit", "inherit"] });
  } else if (line.startsWith("browser ") && browser) browser.stdin.write(line.slice(8) + "\n");
  else if (line === "close") { browser?.stdin.end(); server.close(); input.close(); }
});
})();

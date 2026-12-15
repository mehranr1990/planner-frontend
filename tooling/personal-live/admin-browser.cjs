// Interactive, read-only account diagnosis. No automated E2E workflows.
(async () => {
  const { chromium } = await import("playwright");
  const { createServer } = await import("node:net");
  const { createInterface } = await import("node:readline");
  const { writeFileSync } = await import("node:fs");
  const keys = ["ADMIN_DIAG_EMAIL", "ADMIN_DIAG_PASSWORD", "ADMIN_DIAG_OTP"];
  const sanitize = text => keys.reduce((value, key) => process.env[key] ? value.split(process.env[key]).join(`[redacted ${key}]`) : value, text);
  const server = createServer(socket => {
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      data += chunk;
      if (!data.includes("\n")) return;
      try {
        const values = JSON.parse(data.split("\n")[0]);
        for (const key of keys) if (typeof values[key] === "string" && values[key]) process.env[key] = values[key];
        console.log(JSON.stringify({ adminInputReceived: true, loginReady: Boolean(process.env.ADMIN_DIAG_EMAIL && process.env.ADMIN_DIAG_PASSWORD), otpReady: Boolean(process.env.ADMIN_DIAG_OTP) }));
      } catch { console.log("ADMIN_INPUT_INVALID (values withheld)"); }
      data = "";
      socket.end();
    });
  });
  await new Promise(resolve => server.listen("\\\\.\\pipe\\planexa-admin-readonly-env", resolve));
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ timezoneId: "Asia/Tehran", serviceWorkers: "block" });
  const page = await context.newPage();
  const evidence = { purpose: "Read-only diagnosis of two designated Client accounts; Admin auth is separate", requests: [], observations: [] };
  let gate = Promise.resolve(), next = 0;
  const failed = new Set();
  const origins = new Set(["https://admin.planexa.ir:8443", "https://planexa.ir:8443"]);
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    const authWrite = /^\/api\/v1\/admin\/auth\/(?:sign-in\/email|sign-out|two-factor\/verify-totp)$/.test(url.pathname);
    const key = `${request.method()} ${url.href}`;
    if (!origins.has(url.origin) || failed.has(key) || (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && !authWrite)) {
      evidence.observations.push({ blockedRequest: { method: request.method(), origin: url.origin, path: url.pathname, reason: failed.has(key) ? "previous 5xx; no retry" : "read-only/auth allowlist" } });
      return route.abort();
    }
    const permit = gate.then(async () => {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, next - Date.now())));
      next = Date.now() + 700;
    });
    gate = permit.catch(() => {});
    await permit;
    await route.continue();
  });
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/api/")) evidence.requests.push({ method: response.request().method(), origin: url.origin, path: url.pathname, status: response.status(), requestId: response.headers()["x-request-id"] ?? null });
    if (response.status() >= 500) failed.add(`${response.request().method()} ${response.url()}`);
    if (response.status() === 429) next = Math.max(next, Date.now() + (Number(response.headers()["retry-after"]) || 60) * 1000);
  });
  const save = () => writeFileSync("docs/personal-live-evidence/admin-account-diagnostic.json", sanitize(JSON.stringify(evidence, null, 2)));
  const observe = async label => {
    evidence.observations.push({ label, url: page.url(), recordedAt: new Date().toISOString(), snapshot: sanitize(await page.locator("body").ariaSnapshot()) });
    save();
  };
  console.log("ADMIN_READONLY_READY (separate memory-only login pipe)");
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const source of input) {
    if (source === "close") break;
    try {
      const result = await new Function("page", "context", "browser", "observe", "evidence", `return (async () => { ${source} })()`)(page, context, browser, observe, evidence);
      save(); console.log(sanitize(JSON.stringify(result ?? { completed: true })));
    } catch (error) { save(); console.log(sanitize(JSON.stringify({ error: error.message.slice(0, 350) }))); }
  }
  await context.clearCookies();
  await browser.close();
  server.close();
  for (const key of keys) delete process.env[key];
})().catch(error => { console.log(JSON.stringify({ failed: true, errorType: error.name })); process.exitCode = 1; });

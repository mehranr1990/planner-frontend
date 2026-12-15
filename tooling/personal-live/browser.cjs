// Interactive browser inspection bridge, deliberately not an automated E2E suite.
// Commands arrive individually on stdin; no workflows or test runner are embedded.
(async () => {
  const { chromium } = await import("playwright");
  const { createInterface } = await import("node:readline");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const sanitize = text => ["API_LIVE_EMAIL", "API_LIVE_PASSWORD", "API_LIVE_SECOND_EMAIL", "API_LIVE_SECOND_PASSWORD"].reduce((value, key) => process.env[key] ? value.split(process.env[key]).join(`[redacted ${key}]`) : value, text);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ timezoneId: "Asia/Tehran", serviceWorkers: "block" });
  const page = await context.newPage();
  const evidence = { browser: "Chrome, direct interactive DOM/network inspection", timezone: "Asia/Tehran", requests: [], observations: [] };
  let gate = Promise.resolve();
  let next = 0;
  const failedRequests = new Set();
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://planexa.ir:8443") return route.abort();
    const key = `${route.request().method()} ${url.href}`;
    if (failedRequests.has(key)) {
      evidence.observations.push({ suppressedAutomaticRetry: { method: route.request().method(), path: url.pathname, reason: "previous unexpected 5xx; no repeated server request" } });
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
    evidence.requests.push({ method: response.request().method(), path: url.pathname, status: response.status(), requestId: response.headers()["x-request-id"] ?? null });
    if (response.status() >= 500) failedRequests.add(`${response.request().method()} ${response.url()}`);
    if (response.status() === 429) next = Math.max(next, Date.now() + (Number(response.headers()["retry-after"]) || 60) * 1000);
  });
  page.on("pageerror", error => evidence.observations.push({ pageError: error.message.slice(0, 250) }));
  const save = () => { mkdirSync("docs/personal-live-evidence", { recursive: true }); writeFileSync(`docs/personal-live-evidence/${process.env.PERSONAL_BROWSER_EVIDENCE ?? "browser"}.json`, sanitize(JSON.stringify(evidence, null, 2))); };
  const observe = async label => {
    const snapshot = sanitize(await page.locator("body").ariaSnapshot());
    const observation = { label, url: page.url(), dir: await page.locator("html").getAttribute("dir"), lang: await page.locator("html").getAttribute("lang"), recordedAt: new Date().toISOString(), snapshot };
    evidence.observations.push(observation); save(); return observation;
  };
  const readline = createInterface({ input: process.stdin, crlfDelay: Infinity });
  console.log("BROWSER_READY");
  for await (const source of readline) {
    try { const result = await new Function("page", "context", "browser", "observe", "evidence", `return (async () => { ${source} })()`)(page, context, browser, observe, evidence); save(); console.log(sanitize(JSON.stringify(result ?? { completed: true }))); }
    catch (error) { save(); console.log(JSON.stringify({ error: error.message.slice(0, 350) })); }
  }
  await browser.close();
})().catch(error => { console.log(JSON.stringify({ error: error.message })); process.exitCode = 1; });

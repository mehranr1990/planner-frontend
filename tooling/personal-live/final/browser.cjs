// Direct, individually instructed browser inspection. No E2E suite or scripted journey.
(async () => {
  const { chromium } = await import('playwright');
  const { createInterface } = await import('node:readline');
  const fs = await import('node:fs');
  const origin = 'https://planexa.ir:8443';
  const keys = ['API_LIVE_EMAIL', 'API_LIVE_PASSWORD', 'API_LIVE_SECOND_EMAIL', 'API_LIVE_SECOND_PASSWORD'];
  const sanitize = text => keys.reduce((s, key) => process.env[key] ? s.split(process.env[key]).join('[withheld]') : s, text);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ timezoneId: 'Asia/Tehran', serviceWorkers: 'allow' });
  const page = await context.newPage();
  const evidencePath = 'docs/personal-final-live-evidence/browser.json';
  const evidence = fs.existsSync(evidencePath) ? JSON.parse(fs.readFileSync(evidencePath, 'utf8')) : { observedAt: new Date().toISOString(), type: 'Direct manual DOM/network browser inspection; no E2E suite', requests: [], observations: [], console: [] };
  let gate = Promise.resolve(); let next = 0;
  await context.route('**/*', route => {
    const permit = gate.then(async () => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || url.pathname.startsWith('/api/v1/admin')) return route.abort();
      await new Promise(resolve => setTimeout(resolve, Math.max(0, next - Date.now())));
      next = Date.now() + 800;
      return route.continue();
    });
    gate = permit.catch(() => {}); return permit;
  });
  page.on('response', r => {
    const url = new URL(r.url());
    evidence.requests.push({ method: r.request().method(), path: url.pathname, status: r.status(), requestId: r.headers()['x-request-id'] ?? null });
    if ([429, 503].includes(r.status())) {
      const value = r.headers()['retry-after'];
      next = Math.max(next, Date.now() + (value && /^\d+$/.test(value) ? Number(value) * 1000 : value ? Math.max(0, Date.parse(value) - Date.now()) : 60000));
    }
  });
  page.on('pageerror', e => evidence.console.push({ type: 'pageerror', message: sanitize(e.message.slice(0, 250)) }));
  const save = () => { fs.mkdirSync('docs/personal-final-live-evidence', { recursive: true }); fs.writeFileSync('docs/personal-final-live-evidence/browser.json', sanitize(JSON.stringify(evidence, null, 2))); };
  const observe = async label => {
    // Capture only explicitly selected public/synthetic UI; private Journal/Mood text must never be recorded.
    const observation = { label, recordedAt: new Date().toISOString(), path: new URL(page.url()).pathname, lang: await page.locator('html').getAttribute('lang'), dir: await page.locator('html').getAttribute('dir'), snapshot: sanitize(await page.locator('body').ariaSnapshot()) };
    evidence.observations.push(observation); save(); return observation;
  };
  console.log('BROWSER_READY');
  for await (const source of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (source === 'close') break;
    try { const result = await new Function('page', 'context', 'browser', 'observe', 'evidence', `return (async () => { ${source} })()`)(page, context, browser, observe, evidence); save(); console.log(sanitize(JSON.stringify(result ?? { completed: true }))); }
    catch (e) { save(); console.log(sanitize(JSON.stringify({ error: e.message.slice(0, 300) }))); }
  }
  save(); await browser.close();
})().catch(e => { console.log(JSON.stringify({ error: e.message.slice(0, 300) })); process.exitCode = 1; });

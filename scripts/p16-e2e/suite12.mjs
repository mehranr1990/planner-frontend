// P16 takeover READINESS probe (build "p16T" = NEXT_PUBLIC_LOCAL_TAKEOVER=1). Reports what works; activation stays an owner decision.
import { BASE, launch, startServer, stopServer, freshProfileRoot, waitShell, controlled, step, finish, sleep, bodyText } from "../p14p15-e2e/lib.mjs";
const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite12", engine);
await startServer("p16T");
const a = await launch(engine, root, "main", { guard: false });
const page = await a.ctx.newPage();
await page.goto(`${BASE}/projects`);
await waitShell(page).catch(() => {});
await page.reload();
await waitShell(page).catch(() => {});
await controlled(page).catch(() => {});
const pre = await (await fetch(`${BASE}/local-precache.json`)).json();
await page.waitForFunction(
  async (n) => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
    return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
  },
  pre.assets.length,
  { timeout: 90000 },
);
await step("T1", "online: /projects and /personal/tasks are answered by the local entry under takeover", async () => {
  const out = {};
  for (const p of ["/projects", "/personal/tasks", "/personal/settings"]) {
    await page.goto(`${BASE}${p}`);
    out[p] = await page.waitForSelector("#main-content", { timeout: 15000 }).then(() => true, () => false);
  }
  return [Object.values(out).every(Boolean), out];
});
await a.ctx.close();
stopServer();
await sleep(1000);
const b = await launch(engine, root, "main", { guard: false });
const p2 = await b.ctx.newPage();
await step("T2", "server STOPPED, cold launch: /projects, /personal/tasks and a direct deep URL render from the service worker", async () => {
  const out = {};
  for (const p of ["/projects", "/personal/tasks", "/personal/settings"]) {
    await p2.goto(`${BASE}${p}`, { timeout: 15000 }).catch(() => {});
    out[p] = await p2.waitForSelector("#main-content", { timeout: 8000 }).then(() => true, () => false);
  }
  return [Object.values(out).every(Boolean), out];
});
await b.ctx.close();
finish("suite12", engine);

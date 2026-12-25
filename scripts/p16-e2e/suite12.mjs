// P16 takeover READINESS (build "p16T" = NEXT_PUBLIC_LOCAL_TAKEOVER=1, live API mode; the manifest step maps /personal and /projects to the local shell).
// Online-only prefixes (/teams, /companies, /social, /shared, /messages ...) must NOT be mapped. Activation itself stays an owner decision.
// usage: node scripts/p16-e2e/suite12.mjs <chromium|firefox|webkit>
import { BASE, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, waitText, leaks, realErrors } from "../p14p15-e2e/lib.mjs";
const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite12", engine);
const DB = "planexa-local-device";
await startServer("p16T");
const a = await launch(engine, root, "main", { guard: false });
const page = await a.ctx.newPage();
await page.goto(`${BASE}/projects`);
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
const pre = await (await fetch(`${BASE}/local-precache.json`)).json();
await page.waitForFunction(
  async (n) => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
    return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
  },
  pre.assets.length,
  { timeout: 90000 },
);
await step("T0", "manifest maps ONLY the local shell + /personal + /projects (no Team/Company/Social/Shared/Messages prefix)", async () => {
  const prefixes = pre.shellUrls.map((s) => s.prefix).sort();
  const bad = prefixes.filter((p) => !["/local", "/personal", "/projects"].includes(p));
  return [JSON.stringify(prefixes) === JSON.stringify(["/local", "/personal", "/projects"]) && bad.length === 0, prefixes];
});
await step("T1", "online: /projects, /personal/tasks, /personal/settings are answered by the local entry", async () => {
  const out = {};
  for (const p of ["/projects", "/personal/tasks", "/personal/settings"]) {
    await page.goto(`${BASE}${p}`);
    out[p] = await page.waitForSelector("#main-content", { timeout: 15000 }).then(() => true, () => false);
  }
  return [Object.values(out).every(Boolean), out];
});
let projectId = null;
await step("T2", "create a Project through the takeover URL, then deep-link URLs exist", async () => {
  await page.goto(`${BASE}/projects?sheet=project-new`);
  await waitShell(page);
  for (const name of ["Got it", "Not now"]) await page.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
  await page.getByLabel("Project name").fill("Takeover project");
  await page.getByLabel("Project key").fill("TKO");
  await page.getByRole("button", { name: /^Create/ }).click();
  const d = await pollDb(page, (x) => x.projects?.length === 1, 10000, DB);
  projectId = d.projects[0].id;
  await page.goto(`${BASE}/projects/${projectId}/tasks`);
  await waitShell(page);
  return [!!projectId, projectId];
});
await step("T3", "online-only prefixes are NOT served by the local shell (no local boot id)", async () => {
  const out = {};
  for (const p of ["/teams", "/companies", "/social", "/shared", "/messages"]) {
    await page.goto(`${BASE}${p}`, { timeout: 20000 }).catch(() => {});
    await sleep(800);
    out[p] = await page.evaluate(() => typeof window.__planexaBootId !== "undefined").catch(() => false);
  }
  return [Object.values(out).every((v) => v === false), out];
});
await a.ctx.close();
stopServer();
await sleep(1000);

const b = await launch(engine, root, "main", { guard: false });
const p2 = await b.ctx.newPage();
await step("T4", "server STOPPED, cold launch: /projects, /personal/tasks, /personal/settings render from the service worker", async () => {
  const out = {};
  for (const p of ["/projects", "/personal/tasks", "/personal/settings"]) {
    await p2.goto(`${BASE}${p}`, { timeout: 20000 }).catch(() => {});
    out[p] = await p2.waitForSelector("#main-content", { timeout: 10000 }).then(() => true, () => false);
  }
  return [Object.values(out).every(Boolean), out];
});
await step("T5", "server STOPPED: direct deep link to the Project's Tasks and a refresh render the data", async () => {
  await p2.goto(`${BASE}/projects/${projectId}/tasks`, { timeout: 20000 }).catch(() => {});
  await waitShell(p2);
  await waitText(p2, /Takeover project/, 15000);
  await p2.reload({ timeout: 20000 }).catch(() => {});
  await waitShell(p2);
  await waitText(p2, /Takeover project/, 15000);
  return [true, "deep link + refresh rendered the project"];
});
await step("T6", "server STOPPED: an online-only URL is NOT answered with the local shell", async () => {
  await p2.goto(`${BASE}/teams`, { timeout: 15000 }).catch(() => {});
  await sleep(1200);
  // A failed navigation leaves the PREVIOUS document in some engines: the local shell only counts as "served" when the page really is at /teams.
  const atTeams = p2.url().includes("/teams");
  const local = atTeams && (await p2.evaluate(() => typeof window.__planexaBootId !== "undefined").catch(() => false));
  return [!local, { servedLocalShell: local, url: p2.url() }];
});
await step("T7", "no API request left the page during the offline takeover session", async () => {
  const l = leaks(b.logs);
  return [l.apiish.length === 0, l.apiish.slice(0, 3)];
});
await b.ctx.close();
finish("suite12", engine);

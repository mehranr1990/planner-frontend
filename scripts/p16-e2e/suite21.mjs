// P16 suite 21 (takeover variant of suite 15, real /projects URLs, builds p16T -> p16UT). Original: P16 suite 15: Update with an unsaved PROJECT form draft open. Two builds of the same source ("p16B" -> "p16C", different version/deployment id).
import { BASE, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep } from "../p14p15-e2e/lib.mjs";
const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite15", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}${p}`;
await startServer("p16T");
const h = await launch(engine, root, "main", { guard: false });
const page = await h.ctx.newPage();
await page.goto(L("/projects?sheet=project-new"));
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
for (const name of ["Got it", "Not now"]) await page.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
await page.getByLabel("Project name").fill("Typed before the update");
await pollDb(page, (d) => d.drafts.some((x) => JSON.stringify(x.value).includes("Typed before the update")), 8000, DB);
let boot = await page.evaluate(() => window.__planexaBootId);
stopServer();
await sleep(800);
await startServer("p16UT");
await step("UD1", "new build deployed: Update is OFFERED (not forced) while the Project draft is open", async () => {
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await sleep(6000);
  // The banner sits behind the modal New-project sheet (aria-hidden while it is open): close the sheet with Escape; the draft stays.
  await page.keyboard.press("Escape");
  await sleep(800);
  if (!(await page.getByRole("button", { name: "Update" }).isVisible().catch(() => false))) {
    // Firefox keeps the sheet (and the banner behind it inert): leave the sheet by navigating; the draft is already persisted.
    await page.goto(L("/projects"));
    await waitShell(page);
    await sleep(1500);
  }
  await page.getByRole("button", { name: "Update" }).waitFor({ timeout: 40000 });
  const afterNav = await page.evaluate(() => window.__planexaBootId);
  await sleep(3000);
  const stable = (await page.evaluate(() => window.__planexaBootId)) === afterNav;
  boot = afterNav;
  return [stable, "offered, nothing reloaded by itself"];
});
await step("UD2", "Update with the open Project draft: reloads into the new build and the typed name is restored when the sheet is reopened", async () => {
  await page.getByRole("button", { name: "Update" }).click();
  await page.waitForFunction((b) => window.__planexaBootId && window.__planexaBootId !== b, boot, { timeout: 40000 });
  await waitShell(page);
  await page.waitForFunction(() => /p16UT/.test(document.body.innerText), null, { timeout: 20000 });
  await page.goto(L("/projects?sheet=project-new"));
  await waitShell(page);
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "Typed before the update"), null, { timeout: 15000 });
  const d = await readDb(page, DB);
  return [d.drafts.some((x) => JSON.stringify(x.value).includes("Typed before the update")) && d.projects.length === 0, { drafts: d.drafts.length }];
});
await h.ctx.close();
finish("suite15", engine);

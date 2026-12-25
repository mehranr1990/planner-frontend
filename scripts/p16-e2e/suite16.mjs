// P16 suite 16: SMALL Personal smoke on the LIVE-mode build with NO API (the shared configuration hook used to request the API and disable features).
// Not a rerun of P14/P15. usage: node scripts/p16-e2e/suite16.mjs <chromium|firefox|webkit> [variant: p16B | p16T]
import { BASE, launch, startServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, leaks, realErrors, hydration, opsOf, outboxSince, maxSeq } from "../p14p15-e2e/lib.mjs";
const engine = process.argv[2] || "chromium";
const variant = process.argv[3] || "p16B";
const takeover = variant.endsWith("T");
const root = freshProfileRoot("suite16", engine);
const DB = "planexa-local-device";
const U = (p = "") => `${BASE}${takeover ? "" : "/local"}/personal${p}`;
await startServer(variant);
const { ctx, logs } = await launch(engine, root, "main", { guard: true });
const page = await ctx.newPage();
await page.goto(U("/tasks"));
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
for (const s of ["/tasks/create", "/finance", "/notes", "/habits", "/journal"]) {
  await page.goto(U(s));
  await waitShell(page);
}
logs.errors.length = 0;
logs.urls.length = 0;
await ctx.setOffline(true);
for (const name of ["Got it", "Not now"]) await page.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});

await step("S1", "task create screen is usable (features not 'unknown'): create + complete", async () => {
  await page.goto(U("/tasks/create"));
  await waitShell(page);
  await page.getByLabel("Title").first().fill("Smoke task");
  const seq = maxSeq(await readDb(page, DB));
  await page.getByRole("button", { name: "Create task" }).click();
  await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
  const d = await pollDb(page, (x) => x.tasks?.some((t) => t.title === "Smoke task"), 10000, DB);
  return [d.tasks.some((t) => t.title === "Smoke task") && opsOf(outboxSince(d, seq)).join() === "task:create", opsOf(outboxSince(d, seq))];
});
await step("S2", "expense via the keypad sheet creates account + transaction", async () => {
  await page.goto(U("/finance?sheet=expense"));
  await waitShell(page);
  await sleep(1200);
  const dlg = page.getByRole("dialog");
  for (const d of ["۱", "۲", "۵"]) await dlg.getByRole("button", { name: d, exact: true }).click();
  await dlg.getByText("Food", { exact: true }).first().click();
  await dlg.getByRole("button", { name: "Save expense" }).click();
  const d = await pollDb(page, (x) => (x.financeTransactions?.length ?? 0) === 1, 10000, DB);
  return [d.financeTransactions.length === 1 && d.financeAccounts.length === 1, { tx: d.financeTransactions.length }];
});
await step("S3", "a note can be created", async () => {
  await page.goto(U("/notes"));
  await waitShell(page);
  await sleep(1200);
  await page.getByLabel("Note title").fill("Smoke note");
  await page.getByRole("button", { name: "New note" }).click();
  const d = await pollDb(page, (x) => (x.notesNotes?.length ?? 0) >= 1, 8000, DB);
  return [d.notesNotes.length >= 1, d.notesNotes.length];
});
await step("S4", `zero API / auth / off-origin requests on the ${variant} live build`, async () => {
  const l = leaks(logs);
  return [l.apiish.length === 0 && l.offOrigin.length === 0 && l.blocked.length === 0, l];
});
await step("S5", "no page or hydration errors", async () => [realErrors(logs).length === 0 && hydration(logs).length === 0, { e: realErrors(logs).slice(0, 3) }]);
await ctx.close();
finish("suite16", engine);

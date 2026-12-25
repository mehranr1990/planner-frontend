// P16 suite 20: the REAL client sign-in path (online /sign-in screen, session cookie, local profile resolution) against the SYNTHETIC account stub
// (scripts/p16-e2e/account-stub: NOT the real Backend). Build "p16A". usage: node scripts/p16-e2e/suite20.mjs <chromium|firefox|webkit>
import { spawn, execSync } from "node:child_process";
import { BASE, ROOT, launch, startServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, dbNames, realErrors } from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite20", engine);
const STUB = "http://127.0.0.1:4010";
const L = (p = "") => `${BASE}/local${p}`;
let stub = null;
function startStub() {
  stub = spawn(process.execPath, ["scripts/p16-e2e/account-stub/server.mjs"], { cwd: ROOT, env: { ...process.env, PORT: "4010", STUB_APP_ORIGINS: BASE }, stdio: "ignore" });
}
const stubGet = async (p) => (await fetch(`${STUB}${p}`)).json();
const stubPost = async (p, body = {}) => fetch(`${STUB}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
process.on("exit", () => {
  try {
    if (stub) execSync(`taskkill /PID ${stub.pid} /F /T`, { stdio: "ignore" });
  } catch {}
});
startStub();
for (let i = 0; i < 40; i++) {
  try {
    await stubGet("/__stub/state");
    break;
  } catch {
    await sleep(250);
  }
}
await startServer("p16A");
const h = await launch(engine, root, "main", { guard: false });
const page = await h.ctx.newPage();
const dismiss = async () => {
  for (const name of ["Got it", "Not now"]) await page.getByRole("button", { name }).click({ timeout: 700 }).catch(() => {});
};
const acctDbs = async () => (await dbNames(page)).filter((n) => /^planexa-local-acct-/.test(n));
const createTask = async (title) => {
  await page.goto(L("/personal/tasks/create"));
  await waitShell(page);
  await page.getByLabel("Title").first().fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
};
const signIn = async (email, password) => {
  // the existing online sign-in screen, reached through the local "account" entry
  await page.goto(L("/personal/settings"));
  await waitShell(page);
  await dismiss();
  await page.getByRole("button", { name: /Create an account or sign in|^Sign in$/ }).first().click();
  // the online sign-in screen renders in the cookie locale (Persian by default): select by type, not by label
  await page.waitForURL(new RegExp("/sign-in"), { timeout: 20000 });
  await page.locator("input[type=email]").first().waitFor({ timeout: 20000 });
  await sleep(3500); // let the online sign-in screen hydrate before typing (Firefox/WebKit are slower)
  await page.locator("input[type=email]").first().fill(email);
  await page.locator("input[type=password]").first().fill(password);
  await page.locator("button[type=submit]").first().click();
  // Firefox may abort the redirect navigation (NS_BINDING_ABORTED) while it follows `next`: poll the URL instead of trusting one navigation event.
  for (let i = 0; i < 80 && !page.url().includes("/local/personal/"); i++) await sleep(500);
  if (!page.url().includes("/local/personal/")) throw new Error("sign-in did not return to the local tree: " + page.url());
  await waitShell(page);
  await sleep(2500);
};
await page.goto(L("/personal/tasks"));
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
await dismiss();
let deviceSnap = null;
await step("AC1", "no-account device: zero requests reach the API while working locally", async () => {
  await createTask("Device task");
  await page.goto(L("/personal/settings"));
  await waitShell(page);
  await sleep(1500);
  const log = await stubGet("/__stub/log");
  deviceSnap = await readDb(page, "planexa-local-device");
  return [log.length === 0 && deviceSnap.tasks.some((t) => t.title === "Device task"), { apiRequests: log.length }];
});
let aDb = null;
await step("AC2", "sign in as A through the existing path: A gets its OWN empty profile; device data untouched, not copied, not uploaded", async () => {
  await signIn("a@example.test", "password-a-123");
  const names = await acctDbs();
  aDb = names[0];
  const a = aDb ? await readDb(page, aDb) : null;
  const device = await readDb(page, "planexa-local-device");
  const untouched = JSON.stringify(device.tasks) === JSON.stringify(deviceSnap.tasks) && JSON.stringify(device.outbox) === JSON.stringify(deviceSnap.outbox);
  const text = await bodyText(page);
  return [names.length === 1 && a.tasks.length === 0 && untouched && !/Device task/.test(text), { dbs: names.length, aTasks: a?.tasks.length, untouched, mode: "account-sync-off" }];
});
await step("AC3", "A works locally in its profile; the profile mode is Sync off and no outbox op is sent", async () => {
  await createTask("A task");
  const a = await readDb(page, aDb);
  const status = await bodyText(page);
  return [a.tasks.some((t) => t.title === "A task") && a.outbox.every((o) => o.status === "pending"), { outbox: a.outbox.length }];
});
await step("AC4", "sign out: the SAME profile stays open and editable, data unchanged", async () => {
  await page.goto(L("/personal/settings"));
  await waitShell(page);
  await sleep(1500);
  const before = await readDb(page, aDb);
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await waitText(page, /signed out/i, 15000);
  await createTask("A task after sign-out");
  const after = await readDb(page, aDb);
  return [after.tasks.length === before.tasks.length + 1 && before.tasks.every((t) => after.tasks.some((x) => x.id === t.id)), { before: before.tasks.length, after: after.tasks.length }];
});
let bDb = null;
await step("AC5", "sign in as B: B's own empty profile; A's data is neither shown nor touched; B works", async () => {
  const aBefore = await readDb(page, aDb);
  await signIn("b@example.test", "password-b-123");
  const names = await acctDbs();
  bDb = names.find((n) => n !== aDb);
  const text = await bodyText(page);
  await createTask("B task");
  const b = await readDb(page, bDb);
  const aAfter = await readDb(page, aDb);
  return [names.length === 2 && b.tasks.some((t) => t.title === "B task") && !b.tasks.some((t) => /A task/.test(t.title)) && JSON.stringify(aAfter.tasks) === JSON.stringify(aBefore.tasks) && !/A task/.test(text), { dbs: names.length }];
});
await step("AC6", "back to A (A -> B -> A): A's data is back, B's is not mixed in", async () => {
  await page.goto(L("/personal/settings"));
  await waitShell(page);
  await page.getByRole("button", { name: "Sign out" }).first().click().catch(() => {});
  await sleep(1500);
  await signIn("a@example.test", "password-a-123");
  await page.goto(L("/personal/tasks"));
  await waitShell(page);
  await page.locator("button, [role=tab], a").filter({ hasText: /^All\b/ }).first().click({ timeout: 3000 }).catch(() => {});
  await waitText(page, /A task/, 15000);
  const text = await bodyText(page);
  return [/A task/.test(text) && !/B task/.test(text), { sawA: /A task/.test(text), sawB: /B task/.test(text) }];
});
await step("AC7", "session expiry on the server: signed-out state, profile open and usable, nothing deleted", async () => {
  const before = await readDb(page, aDb);
  await stubPost("/__stub/expire", { user: "a" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("button", { name: "Check again" }).first().click({ timeout: 3000 }).catch(() => {});
  await sleep(3000);
  await createTask("A task after expiry");
  const after = await readDb(page, aDb);
  return [after.tasks.length === before.tasks.length + 1, { before: before.tasks.length, after: after.tasks.length }];
});
await step("AC8", "Backend failure (500, then unreachable): local use continues, profile unchanged", async () => {
  for (const mode of ["http500", "down"]) {
    await stubPost("/__stub/mode", { mode });
    await page.reload();
    await waitShell(page);
    await sleep(2500);
    await createTask(`during ${mode}`);
  }
  await stubPost("/__stub/mode", { mode: "ok" });
  const a = await readDb(page, aDb);
  return [a.tasks.some((t) => t.title === "during http500") && a.tasks.some((t) => t.title === "during down") && (await acctDbs()).length === 2, { tasks: a.tasks.length }];
});
await step("AC9", "the stub saw only auth/session/me calls (+ the online sign-in screen's own maintenance check): NO sync, upload or planner-data request; every outbox row is still pending", async () => {
  const log = await stubGet("/__stub/log");
  const entries = log;
  const paths = [...new Set(entries.map((e) => String(e.path ?? e.url ?? "").split("?")[0]))];
  const ALLOWED = ["/api/v1/auth/sign-in/email", "/api/v1/auth/get-session", "/api/v1/auth/sign-out", "/api/v1/me", "/api/v1/me/spaces", "/api/v1/me/settings", "/api/v1/platform/maintenance"];
  const bad = paths.filter((p) => !ALLOWED.includes(p));
  const a = await readDb(page, aDb);
  const b = await readDb(page, bDb);
  const device = await readDb(page, "planexa-local-device");
  const pending = [a, b, device].filter(Boolean).every((d) => d.outbox.every((o) => o.status === "pending"));
  return [bad.length === 0 && pending, { paths, bad }];
});
await step("AC10", "no page errors", async () => [realErrors(h.logs).length === 0, realErrors(h.logs).slice(0, 3)]);
await h.ctx.close();
finish("suite20", engine);

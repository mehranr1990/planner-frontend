// P14/P15 round 2, suite 7: the round-2 features through the REAL screens on the production build (B), offline after an online preparation.
// usage: node scripts/p14p15-e2e/suite7.mjs <chromium|firefox|webkit>      env P14_SECTIONS=finance,goals,... runs a subset (debug only)
// Each section is a module `suite7-<name>.mjs` with `export default async function run(env)`; it records its checks with step().
import {
  BASE, U, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, waitShell, controlled, hydration, realErrors, leaks, record, step, finish, sleep,
} from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite7", engine);
const ALL = ["finance", "goals", "capture", "habits", "notes", "journal", "insights", "settings", "planning", "focus"];
const picked = process.env.P14_SECTIONS ? process.env.P14_SECTIONS.split(",") : ALL;

await startServer("B");
const { ctx, logs } = await launch(engine, root, "main", { guard: true });
const page = await ctx.newPage();
await page.goto(U("/tasks"));
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
const precache = await (await fetch(`${BASE}/local-precache.json`)).json();
await page.waitForFunction(
  async (n) => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
    return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
  },
  precache.assets.length,
  { timeout: 90000 },
);
// Warm every screen once online, so a lazy chunk is never fetched for the first time offline by accident of the SW.
for (const s of ["", "/finance", "/goals", "/inbox", "/brain-dump", "/habits", "/notes", "/journal", "/insights", "/settings", "/planning", "/review", "/my-day", "/focus", "/notifications", "/tasks/create"]) {
  await page.goto(U(s));
  await waitShell(page);
}
stopServer();
await sleep(600);
await ctx.setOffline(true);
logs.console.length = 0;
logs.requests.length = 0;
logs.urls.length = 0;
await page.goto(U("/tasks"));
await waitShell(page);

/** `seq` is the outbox window start; delta() waits for `pred`, returns {db, o} (rows + exact outbox tuples since the window start) and advances it. */
const env = {
  engine, root, page, ctx, logs, launch, ENGINE_OFFLINE: true,
  seq: maxSeq(await readDb(page)),
  async mark() {
    this.seq = maxSeq(await readDb(page));
  },
  async delta(pred = () => true, timeout = 10000) {
    const db = await pollDb(page, pred, timeout);
    const o = outboxSince(db, this.seq);
    this.seq = maxSeq(db);
    return { db, o };
  },
};

for (const name of picked) {
  const { default: run } = await import(`./suite7-${name}.mjs`);
  try {
    await run(env);
  } catch (e) {
    record(`${name}-ABORT`, `section ${name} aborted`, false, String(e).split("\n")[0]);
  }
}

await step("Z1", "no hydration error, no uncaught page error, nothing sent off origin or to an API during the whole suite", async () => {
  const l = leaks(logs);
  return [hydration(logs).length === 0 && realErrors(logs).length === 0 && l.apiish.length === 0 && l.offOrigin.length === 0 && l.blocked.length === 0, { hydration: hydration(logs).slice(0, 2), errors: realErrors(logs).slice(0, 3), leaks: l }];
});
finish("suite7", engine);

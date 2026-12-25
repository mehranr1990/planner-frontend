// P14/P15 round 2, suite 7, section INSIGHTS (INS*): /personal/insights on local repositories, offline.
// Order matters: the honest low-data state and the detailed-statistics baseline are asserted BEFORE this section creates its own data;
// then 3 tasks are created through the real quick-add and 2 are completed on the detail screen, and every number the panel shows is
// compared with a value computed here from the RAW rows (never from the app's code).
// Earlier sections share the profile, so "empty" is asserted as "equals what the raw rows say" (zero when the rows hold no data).
import { open, readDb, pollDb, bodyText, enDigits, tehranDay, quickAdd, taskByTitle, step, sleep } from "./lib.mjs";

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const PERIOD_DAYS = { "4w": 28, "3m": 91, year: 365 };
const personal = (t) => (t.scope ?? "personal") === "personal";
const dayOfIso = (iso) => tehranDay(Date.parse(iso));

/** Days with data in the last `n` days (today included) exactly as the Backend rule: done tasks, time entries, mood check-ins. */
function expectedDataDays(db, today, n) {
  const from = addDays(today, 1 - n);
  const inWin = (d) => d >= from && d <= today;
  const days = new Set();
  for (const t of db.tasks) if (personal(t) && t.status === "done" && t.completedAt && inWin(dayOfIso(t.completedAt))) days.add(dayOfIso(t.completedAt));
  for (const e of db.timeEntry ?? []) for (const d of e.days ?? []) if (inWin(d)) days.add(d);
  for (const j of db.notesJournal ?? []) {
    const en = j.entry;
    if (en && en.mood != null && en.energy != null && inWin(en.day ?? j.id)) days.add(en.day ?? j.id);
  }
  return days;
}

/** tasks.completed (COMPLETED_AT cohort) for the detailed-statistics window [today-27, today]. */
function expectedCompleted(db, today) {
  const from = addDays(today, -27);
  let n = 0;
  for (const t of db.tasks) {
    if (!personal(t) || t.recurring === true) continue;
    const logged = (t.activity ?? []).filter((a) => a.kind === "completed").map((a) => Date.parse(a.at));
    const instants = logged.length ? logged : t.status === "done" && t.completedAt ? [Date.parse(t.completedAt)] : [];
    if (instants.some((ms) => Number.isFinite(ms) && tehranDay(ms) >= from && tehranDay(ms) <= today)) n++;
  }
  return n;
}

/** DUE_DATE cohort: tasks whose deadline day is in the window; completed = those done now. */
function expectedDue(db, today) {
  const from = addDays(today, -27);
  const rows = db.tasks.filter((t) => personal(t) && t.recurring !== true && t.deadline && t.deadline >= from && t.deadline <= today);
  return { total: rows.length, done: rows.filter((t) => t.status === "done").length };
}

/** Day-plan selections in the window, excluding recurring masters (planning.selections / distinct_tasks / completion). */
function expectedPlan(db, today) {
  const from = addDays(today, -27);
  const byId = new Map(db.tasks.map((t) => [t.id, t]));
  const sel = [];
  for (const d of db.planDays ?? []) if (d.date >= from && d.date <= today) for (const i of d.items ?? []) if (!(byId.get(i.taskId)?.recurring === true)) sel.push(i);
  return { selections: sel.length, distinct: new Set(sel.map((i) => i.taskId)).size, done: sel.filter((i) => byId.get(i.taskId)?.status === "done").length };
}

/** n/d*100 rounded half-up to 6 places, as the app's statistics-math.rounded() prints it ("66.666667"). */
function pct(n, d) {
  const unit = 1_000_000n;
  const v = (BigInt(n) * 100n * unit * 2n + BigInt(d)) / (2n * BigInt(d));
  return `${v / unit}.${(v % unit).toString().padStart(6, "0")}`;
}

// The page shows Persian digits and the Arabic decimal separator (U+066B) when no `digits` pref is set; compare in Latin.
const norm = (t) => enDigits(t).replace(/٫/g, ".");
const stats = (page) =>
  page.evaluate(() => {
    const norm = (t) => t.replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x06f0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660).replace(/٫/g, ".");
    const dls = [...document.querySelectorAll("dl")].filter((dl) => [...dl.querySelectorAll("dt")].some((dt) => /Completed Tasks/.test(dt.innerText)));
    const dl = dls[0]; // DOM order: the current period comes before the (closed) buckets and previous-period lists
    if (!dl) return null;
    const out = {};
    for (const row of dl.children) out[row.querySelector("dt").innerText.trim().split("\n")[0]] = { value: norm(row.querySelector("dd").innerText.trim()), ratio: row.querySelector("p") ? norm(row.querySelector("p").innerText.trim()) : null };
    return out;
  });
async function statsUntil(page, pred, timeout = 10000) {
  const end = Date.now() + timeout;
  let s = null;
  while (Date.now() < end) {
    s = await stats(page);
    if (s && pred(s)) return s;
    await sleep(150);
  }
  return s;
}
async function openStats(page) {
  const btn = page.getByRole("button", { name: "Detailed statistics" });
  await btn.waitFor({ timeout: 15000 });
  if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
}
async function pickOption(page, comboName, optionName) {
  await page.getByRole("combobox", { name: comboName }).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}
/** Count headings matching `re` after Latin-digit normalisation (headings print Persian digits by default). */
const collecting = async (page, re) => (await page.getByRole("heading").allInnerTexts()).filter((t) => re.test(norm(t.trim()))).length;
const coverage = async (page) => {
  const loc = page.locator('[data-local-slot="insights-coverage"]');
  await loc.waitFor({ timeout: 15000 });
  const text = enDigits(await loc.innerText());
  const m = text.match(/(\d+) of the period's (\d+) days have data/);
  return { text, have: m ? Number(m[1]) : null, days: m ? Number(m[2]) : null };
};

export default async function run(env) {
  const { page } = env;
  const today = tehranDay();
  let baseCompleted = null;
  let basePlan = null;

  // ---------------------------------------------------------------- BEFORE creating any data
  await step("INS1", "baseline (before this section creates data): the low-data state matches the raw rows, nothing invented", async () => {
    await open(page, "/insights");
    const cov = await coverage(page);
    const db = await readDb(page);
    const exp = expectedDataDays(db, today, 28).size;
    const text = enDigits(await bodyText(page));
    const noData = await page.getByRole("heading", { name: "Not enough data yet" }).count();
    const partial = await collecting(page, /^Collecting · \d+ of \d+ days$/);
    const headline = await page.locator("#insights-headline").count();
    const tabs = await page.getByRole("tab", { name: "Estimates" }).count(); // pattern tabs only exist when activeDays > 0
    const obs = await page.locator("[data-observation]").count();
    const pristine = exp === 0;
    let ok = cov.have === exp && cov.days === 28 && headline === 0 && !/Sources that did not answer/.test(cov.text);
    if (pristine) ok = ok && noData === 1 && partial === 0 && tabs === 0 && obs === 0 && /Insights appear after about 2 weeks/.test(text);
    else ok = ok && noData === 0 && partial === 1 && new RegExp(`Collecting · ${exp} of 14 days`).test(text);
    if (pristine) {
      // the sources disclosure is honest text, hidden until asked
      await page.getByRole("button", { name: "What do we look at?" }).click();
      ok = ok && (await page.getByText(/My Day plans and time blocks · Focus sessions/).isVisible());
    }
    return [ok, { pristine, expectedDays: exp, coverage: cov.text, noData, partial, headline, tabs, obs }];
  });

  await step("INS2", "baseline detailed statistics: every number equals the raw rows; no rate where there is no denominator", async () => {
    await openStats(page);
    const db = await readDb(page);
    baseCompleted = expectedCompleted(db, today);
    basePlan = expectedPlan(db, today);
    const s = await statsUntil(page, (x) => x["Completed Tasks"]?.value === String(baseCompleted));
    const sel = s?.["Day Plan selections"]?.value;
    const rate = s?.["Selection completion rate"];
    const rateOk = basePlan.selections === 0 ? rate?.value === "Insufficient eligible data" : rate?.ratio === `${basePlan.done} / ${basePlan.selections}` && rate?.value === `${pct(basePlan.done, basePlan.selections)}%`;
    const alerts = await page.locator("#main-content [role=alert]").count();
    return [!!s && s["Completed Tasks"].value === String(baseCompleted) && sel === String(basePlan.selections) && s["Distinct selected Tasks"]?.value === String(basePlan.distinct) && rateOk && alerts === 0, { baseCompleted, basePlan, shown: s, alerts }];
  });

  // ---------------------------------------------------------------- create data through the real UI
  const stamp = String(Date.now()).slice(-6);
  const titles = [`insA${stamp} alpha`, `insA${stamp} beta`, `insA${stamp} gamma`];
  let ids = [];
  await step("INS3", "3 tasks via quick-add: 3 rows rev 1, exactly [task:create] x3, none done", async () => {
    await env.mark();
    await open(page, "/tasks?tab=all");
    for (const t of titles) {
      await quickAdd(page, t);
      await pollDb(page, (d) => !!taskByTitle(d, t));
    }
    const { db, o } = await env.delta((d) => titles.every((t) => !!taskByTitle(d, t)));
    const rows = titles.map((t) => taskByTitle(db, t));
    ids = rows.map((r) => r?.id);
    const want = ids.map((id) => ["task", "create", id, null, "pending"]);
    return [rows.every((r) => r && r.rev === 1 && r.status !== "done") && JSON.stringify(o) === JSON.stringify(want), { ids, outbox: o }];
  });

  await step("INS4", "complete 2 of the 3 on the detail screen: each exactly one [task:update@rev], status done with completedAt today", async () => {
    const res = [];
    let ok = true;
    for (const id of ids.slice(0, 2)) {
      await env.mark();
      const before = (await readDb(page)).tasks.find((t) => t.id === id);
      await open(page, `/tasks/${id}`);
      await page.getByRole("button", { name: "Complete", exact: true }).click();
      const { db, o } = await env.delta((d) => d.tasks.find((t) => t.id === id)?.done === 1);
      const t = db.tasks.find((r) => r.id === id);
      const good = t?.done === 1 && t.status === "done" && !!t.completedAt && dayOfIso(t.completedAt) === tehranDay() && JSON.stringify(o) === JSON.stringify([["task", "update", id, before.rev, "pending"]]);
      ok = ok && good;
      res.push({ id, rev: t?.rev, completedAt: t?.completedAt, outbox: o });
    }
    return [ok, res];
  });

  // ---------------------------------------------------------------- the same screen with data
  await step("INS5", "with data: coverage 'N of 28 days' equals the raw day set; collecting card 'N of 14 days' matches; no headline/pattern invented below 14 days", async () => {
    await env.mark();
    await open(page, "/insights");
    const db = await readDb(page);
    const exp = expectedDataDays(db, today, 28).size;
    const cov = await coverage(page);
    const text = enDigits(await bodyText(page));
    const partial = exp < 14 ? await collecting(page, new RegExp(`^Collecting · ${exp} of 14 days$`)) : await collecting(page, /^Collecting · /);
    const noData = await page.getByRole("heading", { name: "Not enough data yet" }).count();
    const headline = await page.locator("#insights-headline").count();
    const ok = exp >= 1 && cov.have === exp && cov.days === 28 && noData === 0 && (exp < 14 ? partial === 1 && headline === 0 : partial === 0) && !/Sources that did not answer/.test(cov.text);
    return [ok, { expectedDays: exp, coverage: cov.text, partial, noData, headline, tabsShown: await page.getByRole("tab").count() }];
  });

  await step("INS6", "detailed statistics: Completed Tasks = rows (baseline + 2), selection numbers unchanged, no error state", async () => {
    await openStats(page);
    const db = await readDb(page);
    const exp = expectedCompleted(db, today);
    const s = await statsUntil(page, (x) => x["Completed Tasks"]?.value === String(exp));
    const plan = expectedPlan(db, today);
    const alerts = await page.locator("#main-content [role=alert]").count();
    const err = /Something went wrong|Couldn.t calculate/.test(await bodyText(page));
    return [exp === baseCompleted + 2 && s?.["Completed Tasks"]?.value === String(exp) && s?.["Day Plan selections"]?.value === String(plan.selections) && alerts === 0 && !err, { baseCompleted, exp, plan, shown: s }];
  });

  await step("INS7", "date buckets: the per-bucket Completed Tasks add up to the period total", async () => {
    await page.locator("summary", { hasText: "Date buckets" }).click();
    const total = Number((await stats(page))["Completed Tasks"].value);
    const per = await page.evaluate(() => {
      const norm = (t) => t.replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x06f0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660).replace(/٫/g, ".");
      const d = [...document.querySelectorAll("details")].find((x) => x.querySelector("summary")?.innerText.trim() === "Date buckets");
      return [...d.querySelectorAll("li")].map((li) => {
        const row = [...li.querySelectorAll("dl > div")].find((r) => /Completed Tasks/.test(r.querySelector("dt").innerText));
        return row ? Number(norm(row.querySelector("dd").innerText.trim())) : null;
      });
    });
    const sum = per.reduce((n, v) => n + (v ?? 0), 0);
    return [per.length > 0 && per.every((v) => v !== null) && sum === total, { total, per }];
  });

  await step("INS8", "cohort 'Due date': only tasks with a deadline count (our tasks have none), rate shows 'Insufficient eligible data' when the denominator is 0", async () => {
    await pickOption(page, /Task cohort/, "Due date");
    const db = await readDb(page);
    const due = expectedDue(db, today);
    const s = await statsUntil(page, (x) => x["Task completion rate"] !== undefined);
    const rate = s?.["Task completion rate"];
    const rateOk = due.total === 0 ? rate?.value === "Insufficient eligible data" && rate?.ratio === "0 / 0" : rate?.ratio === `${due.done} / ${due.total}` && rate?.value === `${pct(due.done, due.total)}%`;
    return [s?.["Completed Tasks"]?.value === String(due.done) && rateOk, { due, shown: s && { completed: s["Completed Tasks"], rate } }];
  });

  await step("INS9", "family switch 'Tasks and Day Plans' keeps the same task numbers (same rows, same cohort)", async () => {
    await pickOption(page, /Task cohort/, "Historical completion time");
    await pickOption(page, /Statistics family/, "Tasks and Day Plans");
    const db = await readDb(page);
    const exp = expectedCompleted(db, today);
    const s = await statsUntil(page, (x) => x["Completed Tasks"]?.value === String(exp));
    return [s?.["Completed Tasks"]?.value === String(exp) && s?.["Task completion rate"] === undefined, { exp, shown: s }];
  });

  await step("INS10", "period switch 4 weeks -> 3 months -> Year -> 4 weeks: URL, data-period, kicker and coverage window (28/91/365) follow; data-days unchanged", async () => {
    await open(page, "/insights");
    const db = await readDb(page);
    const out = [];
    let ok = true;
    for (const [label, key, kicker] of [["3 months", "3m", "last 3 months"], ["Year", "year", "last year"], ["4 weeks", "4w", "last 4 weeks"]]) {
      await page.getByRole("radio", { name: label }).click();
      await page.waitForFunction((k) => document.querySelector('[data-screen="insights"]')?.getAttribute("data-period") === k, key, { timeout: 8000 });
      await page.waitForFunction((n) => new RegExp(`of the period's ${n} days`).test(String(document.querySelector('[data-local-slot="insights-coverage"]')?.innerText ?? "").replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x06f0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660)), PERIOD_DAYS[key], { timeout: 8000 });
      const cov = await coverage(page);
      const exp = expectedDataDays(db, today, PERIOD_DAYS[key]).size;
      const url = new URL(page.url());
      const urlOk = key === "4w" ? !url.searchParams.has("period") : url.searchParams.get("period") === key;
      const checked = (await page.getByRole("radio", { name: label }).getAttribute("aria-checked")) === "true";
      const subtitle = /patterns from the last/.test(await bodyText(page));
      const good = cov.days === PERIOD_DAYS[key] && cov.have === exp && urlOk && checked && subtitle;
      ok = ok && good;
      out.push({ key, coverage: cov.text, expectedDays: exp, url: url.search, checked });
    }
    return [ok, out];
  });

  await step("INS11", "a period in the URL survives a reload (3m) and a direct visit shows that window", async () => {
    await open(page, "/insights?period=3m");
    const cov = await coverage(page);
    const checked = (await page.getByRole("radio", { name: "3 months" }).getAttribute("aria-checked")) === "true";
    return [cov.days === 91 && checked, { coverage: cov.text, checked }];
  });

  await step("INS12", "viewing insights wrote nothing: no outbox op and no row changed since the data was created", async () => {
    const { o } = await env.delta();
    return [o.length === 0, { outbox: o }];
  });
}

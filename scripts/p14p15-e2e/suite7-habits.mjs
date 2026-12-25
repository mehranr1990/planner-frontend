// P14/P15 round 2, suite 7, section HABITS (HB*): the habit detail "Habit statistics and records" panel and entry CORRECTION with history,
// driven through the real online screens (features/habits/habit-records.tsx) mounted on the local gap (repos/habits/records-gap.ts).
// Local model facts the assertions rely on (read from the sources, not assumed):
//  - the entry id is the DAY; revisions live in habitEntryRevisions as `${habitId}|${day}|${rev}`; a correction is a habit:update (rev + 1);
//  - the stats/entries window is [from, to) with `to` EXCLUSIVE (Backend semantics), and the panel's default `to` is today, so TODAY is
//    outside the default window: the test moves "To" to tomorrow through the real date picker before it looks at today's numbers;
//  - the local correction accepts a value only (no note field exists in the habit entry model or the panel).
import { open, step, opsOf, enDigits } from "./lib.mjs";

const HABIT = "Hydrate";
const nextDay = (d) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
};

/** The records <dl> as { "Current streak": "1", ... } (Latin digits). */
const readStats = (page) =>
  page.evaluate(() => {
    const dl = [...document.querySelectorAll("dl")].find((d) => d.textContent.includes("Current streak"));
    if (!dl) return null;
    const out = {};
    for (const dt of dl.querySelectorAll("dt")) out[dt.textContent.trim()] = dt.nextElementSibling?.textContent.trim() ?? null;
    return out;
  }).then((s) => (s ? Object.fromEntries(Object.entries(s).map(([k, v]) => [k, enDigits(v)])) : null));

async function waitStats(page, pred, timeout = 10000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await readStats(page);
    if (last && pred(last)) return last;
    await page.waitForTimeout(150);
  }
  return last;
}

/** Entry-history lines "Revision N · Kind · value" in the order the screen prints them (newest first). */
const historyLines = async (page) =>
  (await page.locator("p").filter({ hasText: /^Revision [\d۰-۹]+ · / }).allInnerTexts()).map((t) => enDigits(t.trim()));

export default async function run(env) {
  const { page } = env;
  let hid = null;
  let day = null;
  await env.mark();

  await step("HB1", "create a quantity habit (8 glasses) through the sheet: row rev 1 + exactly [habit:create]", async () => {
    await open(page, "/habits");
    await page.getByRole("button", { name: "New habit" }).first().click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(HABIT);
    await page.getByLabel("Target amount").fill("8");
    await page.getByLabel("Unit", { exact: true }).fill("glasses");
    await page.getByRole("button", { name: "Create habit" }).click();
    const { db, o } = await env.delta((d) => d.habits.some((h) => h.title === HABIT));
    const h = db.habits.find((x) => x.title === HABIT);
    hid = h?.id;
    day = h?.startDay;
    return [
      !!h && h.rev === 1 && h.target?.amount === 8 && h.target.unit === "glasses" && h.doneDays.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(day) && o.length === 1 && o[0][0] === "habit" && o[0][1] === "create" && o[0][2] === h.id && o[0][4] === "pending",
      { row: h && { id: h.id, rev: h.rev, target: h.target, startDay: h.startDay }, outbox: o },
    ];
  });

  await step("HB2", "check today (Today tile): rev 2, doneDays [today], revision 1 = QUANTITY 8 RECORDED, exactly [habit:update@1]", async () => {
    await page.getByRole("button", { name: /^Hydrate: not done yet/ }).first().click();
    const { db, o } = await env.delta((d) => d.habits.find((h) => h.id === hid)?.rev >= 2);
    const h = db.habits.find((x) => x.id === hid);
    const revs = db.habitEntryRevisions.filter((r) => r.habitId === hid);
    const r1 = revs[0];
    return [
      h.rev === 2 && JSON.stringify(h.doneDays) === JSON.stringify([day]) && revs.length === 1 && r1.rev === 1 && r1.localDate === day && r1.kind === "QUANTITY" && r1.state === "RECORDED" && r1.value === "8" && r1.id === `${hid}|${day}|1` &&
        opsOf(o).join() === "habit:update@1" && o[0][2] === hid,
      { rev: h.rev, doneDays: h.doneDays, revisions: revs, outbox: o },
    ];
  });

  await step("HB3", "habit detail: the records panel opens (read only), To moved to tomorrow shows exact stats for today (1 completed, streak 1, 1 / 1), the schedule and ONE entry", async () => {
    await open(page, `/habits/${hid}`);
    const toggle = page.getByRole("button", { name: "Habit statistics and records" });
    const closedBefore = (await toggle.getAttribute("aria-expanded")) === "false";
    await toggle.click();
    await page.getByRole("heading", { name: "Entry history" }).waitFor({ timeout: 10000 });
    // the date pickers are the two labelled grids: From, then To (`to` is exclusive, so tomorrow makes today part of the window)
    const toPicker = page.locator("label").filter({ has: page.locator('table[role="grid"]') }).nth(1);
    const tomorrow = nextDay(day);
    if ((await toPicker.locator(`[data-day="${tomorrow}"]`).count()) === 0) await toPicker.getByRole("button", { name: "Next month" }).click();
    await toPicker.locator(`[data-day="${tomorrow}"]`).click();
    const s = await waitStats(page, (v) => v.Completed === "1");
    const entryButtons = await page.getByRole("button", { name: /· Quantity$/ }).count();
    const body = enDigits(await page.evaluate(() => document.body.innerText));
    const { o } = await env.delta();
    return [
      closedBefore && s?.["Current streak"] === "1" && s["Longest streak"] === "1" && s["Due days"] === "1" && s.Completed === "1" && s.Skipped === "0" && s.Missed === "0" && s.Pending === "0" &&
        s["Completed / eligible due days"] === "1 / 1" && /Schedules and effective dates/.test(body) && /Schedule starts/.test(body) && /· 8 · \S+ · Active · Daily/.test(body) && entryButtons === 1 && o.length === 0,
      { closedBefore, stats: s, entryButtons, writes: o },
    ];
  });

  await step("HB4", "select the day's entry: shows QUANTITY 8, the correction field is prefilled 8 and the history lists exactly revision 1 (no write)", async () => {
    const entry = page.getByRole("button", { name: /· Quantity$/ });
    await entry.click();
    await page.getByLabel("Corrected value").waitFor({ timeout: 10000 });
    await page.waitForFunction(() => /Revision [\d۰-۹]+ · /.test(document.body.innerText), null, { timeout: 10000 });
    const pressed = await entry.getAttribute("aria-pressed");
    const value = await page.getByLabel("Corrected value").inputValue();
    const lines = await historyLines(page);
    const { o } = await env.delta();
    return [pressed === "true" && value === "8" && lines.length === 1 && lines[0] === "Revision 1 · Quantity · 8" && o.length === 0, { pressed, value, lines, writes: o }];
  });

  await step("HB5", "a malformed correction (1.2345, more than 3 decimals) is refused with the honest failure notice and writes nothing", async () => {
    await page.getByLabel("Corrected value").fill("1.2345");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("This action could not be completed.").first().waitFor({ timeout: 10000 });
    const { db, o } = await env.delta();
    const h = db.habits.find((x) => x.id === hid);
    return [o.length === 0 && h.rev === 2 && db.habitEntryRevisions.filter((r) => r.habitId === hid).length === 1, { rev: h.rev, revisions: db.habitEntryRevisions.length, writes: o }];
  });

  await step("HB6", "correct the value 8 -> 5: rev 3, amounts[today]=5, not done; revisions 1(8) + 2(5); exactly [habit:update@2]; history lists 2 then 1; stats now pending 1, 0 / 1", async () => {
    await page.getByLabel("Corrected value").fill("5");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.habits.find((h) => h.id === hid)?.rev >= 3);
    const h = db.habits.find((x) => x.id === hid);
    const revs = db.habitEntryRevisions.filter((r) => r.habitId === hid).sort((a, b) => a.rev - b.rev);
    await page.waitForFunction(() => /Revision [2٢۲] · /.test(document.body.innerText), null, { timeout: 10000 });
    const lines = await historyLines(page);
    const s = await waitStats(page, (v) => v.Completed === "0");
    return [
      h.rev === 3 && h.amounts?.[day] === 5 && !h.doneDays.includes(day) && revs.length === 2 && revs[0].value === "8" && revs[0].state === "RECORDED" && revs[1].rev === 2 && revs[1].value === "5" && revs[1].kind === "QUANTITY" && revs[1].state === "RECORDED" && revs[1].id === `${hid}|${day}|2` &&
        opsOf(o).join() === "habit:update@2" && JSON.stringify(lines) === JSON.stringify(["Revision 2 · Quantity · 5", "Revision 1 · Quantity · 8"]) &&
        s?.Completed === "0" && s.Pending === "1" && s["Current streak"] === "0" && s["Longest streak"] === "0" && s["Due days"] === "1" && s["Completed / eligible due days"] === "0 / 1",
      { rev: h.rev, amounts: h.amounts, doneDays: h.doneDays, revisions: revs, lines, stats: s, outbox: o },
    ];
  });

  await step("HB7", "void the entry (window.confirm accepted): rev 4, day cleared, revision 3 = VOID keeping QUANTITY 5, exactly [habit:update@3]; Save/Void then disabled", async () => {
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Void entry" }).click();
    const { db, o } = await env.delta((d) => d.habits.find((h) => h.id === hid)?.rev >= 4);
    const h = db.habits.find((x) => x.id === hid);
    const revs = db.habitEntryRevisions.filter((r) => r.habitId === hid).sort((a, b) => a.rev - b.rev);
    const r3 = revs[2];
    await page.waitForFunction(() => /Revision [3٣۳] · /.test(document.body.innerText), null, { timeout: 10000 });
    const lines = await historyLines(page);
    const saveDisabled = await page.getByRole("button", { name: "Save", exact: true }).isDisabled();
    const voidDisabled = await page.getByRole("button", { name: "Void entry" }).isDisabled();
    return [
      h.rev === 4 && !h.doneDays.includes(day) && h.amounts?.[day] === undefined && revs.length === 3 && r3.rev === 3 && r3.state === "VOID" && r3.kind === "QUANTITY" && r3.value === "5" && opsOf(o).join() === "habit:update@3" && lines.length === 3 && lines[0] === "Revision 3 · Quantity · 5" && saveDisabled && voidDisabled,
      { rev: h.rev, amounts: h.amounts, revisions: revs, lines, saveDisabled, voidDisabled, outbox: o },
    ];
  });
}

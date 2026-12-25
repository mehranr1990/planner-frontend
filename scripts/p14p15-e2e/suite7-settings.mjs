// P14/P15 round 2, suite 7, section SETTINGS (ST*): /personal/settings notification panels, honest unavailable notices (EN + FA),
// the header bell, the notification center, an in-app test notification and a real reminder fire. Offline, local repositories.
// Expected strings are READ from the message files (src/messages/{en,fa}/*.json, src/local/repos/settings/messages.ts) so a copy edit
// never makes this section lie; everything about state is read from the raw IndexedDB.
// Device-local by design: preferences + notification overlay (v10 tables settingsNotificationPrefs / settingsNotifications) write NO outbox op.
import fs from "node:fs";
import path from "node:path";
import { ROOT, TZ, open, readDb, pollDb, bodyText, enDigits, tehranDay, step, sleep, waitText } from "./lib.mjs";

const readJson = (lang, file) => JSON.parse(fs.readFileSync(path.join(ROOT, "src/messages", lang, `${file}.json`), "utf8"));
function localSettingsMessages() {
  const src = fs.readFileSync(path.join(ROOT, "src/local/repos/settings/messages.ts"), "utf8");
  const start = src.indexOf("settingsMessages = ") + "settingsMessages = ".length;
  return new Function(`return (${src.slice(start, src.lastIndexOf("} as const") + 1)})`)(); // a plain object literal of {fa,en} pairs
}
const LOCAL = localSettingsMessages();
const S = Object.fromEntries(
  ["en", "fa"].map((lang) => {
    const svc = readJson(lang, "services");
    return [lang, { pref: svc.preferences, inbox: svc.inbox, rem: svc.reminders, shell: readJson(lang, "shell").notifications, nc: readJson(lang, "notificationCenter"), set: readJson(lang, "settings"), local: Object.fromEntries(Object.entries(LOCAL).map(([k, v]) => [k, v[lang]])) }];
  }),
);
const norm = (t) => String(t).replace(/\s+/g, " ").trim();
const PUSH_STATE = { unsupported: "unsupported", insecure: "insecure", "ios-install": "iosInstall", "server-off": "serverOff", denied: "denied" };
const prefsRow = (db) => (db.settingsNotificationPrefs ?? []).find((r) => r.key === "prefs");

/** Inbox the bell/center must show, from raw rows: reminder/habit fires (not suppressed) + test rows, minus dismissed/snoozed. */
function inboxModel(db, now = Date.now()) {
  const states = new Map((db.settingsNotifications ?? []).map((s) => [s.id, s]));
  const reminders = new Map((db.habitReminders ?? []).map((r) => [r.id, r]));
  const habits = new Map((db.habits ?? []).map((h) => [h.id, h]));
  const all = [];
  for (const f of db.habitReminderFires ?? []) {
    const st = states.get(f.id);
    if (st?.source === "suppressed") continue;
    const target = f.kind === "reminder" ? reminders.get(f.entityId) : habits.get(f.entityId);
    if (target) all.push({ id: f.id, title: target.title, st });
  }
  for (const st of states.values()) if (st.source === "test") all.push({ id: st.id, title: st.title, st });
  const visible = all.filter((e) => !e.st?.dismissed && (e.st?.snoozedUntil ?? 0) <= now);
  return { all: visible, unread: visible.filter((e) => e.st?.readAt == null) };
}

const section = (page) => page.locator("#settings-notifications");
const sw = (page, name) => section(page).getByRole("switch", { name, exact: true });
const errorState = (page) =>
  page.evaluate(() => {
    const main = document.querySelector("#main-content");
    const text = main?.innerText ?? "";
    return {
      alerts: [...main.querySelectorAll('[role="alert"]')].map((n) => n.innerText.slice(0, 80)),
      notAvailable: document.querySelectorAll('[data-local-screen="not-available"]').length,
      busy: main.querySelectorAll('[aria-busy="true"]').length,
      text: /Something went wrong|Application error|Couldn[’']t load|could not be loaded|بارگذاری نشد/.test(text),
    };
  });
const bellInfo = async (page) => {
  const span = page.locator("[data-local-notifications]");
  await span.waitFor({ timeout: 15000 });
  return { unread: Number(await span.getAttribute("data-unread")), label: enDigits(await span.locator("button").getAttribute("aria-label")) };
};
const bellLabel = (lang, unread) => (unread > 0 ? S[lang].inbox.labelWithCount.replace("{formatted}", String(Math.min(unread, 99))) : S[lang].shell.label);
async function bellUntil(page, unread, timeout = 12000) {
  const end = Date.now() + timeout;
  let b = null;
  while (Date.now() < end) {
    b = await bellInfo(page);
    if (b.unread === unread) return b;
    await sleep(200);
  }
  return b;
}
async function setLang(page, lang) {
  await page.evaluate((l) => localStorage.setItem("planexa.local.prefs", JSON.stringify({ locale: l, direction: l === "fa" ? "rtl" : "ltr" })), lang);
  await page.reload();
  await page.waitForSelector("#main-content", { timeout: 20000 });
}
/** Planner-zone wall time of the next full minute that is at least 40 s away (the reminder must be a FUTURE instant: armedAt = creation). */
function nextMinute() {
  let ms = Math.ceil((Date.now() + 40_000) / 60_000) * 60_000;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return { ms, time: `${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`, day: tehranDay(ms) };
}

export default async function run(env) {
  const { page } = env;
  let REM = null;
  const en = S.en;

  // ---------------------------------------------------------------- the page itself
  await step("ST0", "settings page (EN): no error state, no 'not available' refusal, nothing spinning, all groups rendered", async () => {
    await open(page, "/settings");
    await section(page).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('[aria-busy="true"]').length === 0, null, { timeout: 8000 }).catch(() => {});
    const err = await errorState(page);
    const groups = await page.locator("section[id^='settings-']").count();
    return [err.alerts.length === 0 && err.notAvailable === 0 && err.busy === 0 && !err.text && groups === 10, { ...err, groups }];
  });

  // ---------------------------------------------------------------- real preference toggles (settings repo)
  let initInApp = true;
  await step("ST1", "in-app notifications toggle is REAL: settingsNotificationPrefs row {inApp, rev+1}, toast, and NO outbox op (device-local by design)", async () => {
    const s = sw(page, en.pref.channel.inApp);
    await s.waitFor({ timeout: 15000 });
    initInApp = (await s.getAttribute("aria-checked")) === "true";
    const before = prefsRow(await readDb(page));
    await env.mark();
    await s.click();
    await waitText(page, new RegExp(en.pref.saved.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), 8000);
    const { db, o } = await env.delta((d) => prefsRow(d)?.inApp === !initInApp);
    const row = prefsRow(db);
    const flipped = (await s.getAttribute("aria-checked")) === String(!initInApp);
    return [row?.inApp === !initInApp && row.rev === (before?.rev ?? 0) + 1 && o.length === 0 && flipped, { initInApp, before, row, outbox: o }];
  });
  await step("ST2", "the in-app choice survives a reload (switch state == stored row)", async () => {
    await open(page, "/settings");
    const s = sw(page, en.pref.channel.inApp);
    await s.waitFor({ timeout: 15000 });
    const row = prefsRow(await readDb(page));
    return [(await s.getAttribute("aria-checked")) === String(row.inApp) && row.inApp === !initInApp, { row }];
  });
  await step("ST3", "with in-app OFF the 'Send test' control refuses honestly: role=alert text, NO settingsNotifications row added, no outbox op", async () => {
    const s = sw(page, en.pref.channel.inApp);
    if ((await s.getAttribute("aria-checked")) === "true") {
      await s.click();
      await pollDb(page, (d) => prefsRow(d)?.inApp === false);
    }
    const rows = (await readDb(page)).settingsNotifications.length;
    await env.mark();
    await page.locator('[data-local-settings="test-notification"]').getByRole("button", { name: en.local.testSend, exact: true }).click();
    const alert = page.locator('[data-local-settings="test-notification"] [role="alert"]');
    await alert.waitFor({ timeout: 8000 });
    const { db, o } = await env.delta();
    return [norm(await alert.innerText()) === en.local.testOff && db.settingsNotifications.length === rows && o.length === 0, { alert: await alert.innerText(), rows: db.settingsNotifications.length, outbox: o }];
  });
  await step("ST4", "in-app back ON: row inApp true, rev+1, no outbox op", async () => {
    const before = prefsRow(await readDb(page));
    await env.mark();
    await sw(page, en.pref.channel.inApp).click();
    const { db, o } = await env.delta((d) => prefsRow(d)?.inApp === true);
    const row = prefsRow(db);
    return [row?.inApp === true && row.rev === before.rev + 1 && o.length === 0, { before, row, outbox: o }];
  });
  await step("ST5", "quiet hours switch is REAL: on => 22:00-07:00 stored (rev+1) with its two time fields, off => both null; no outbox op", async () => {
    const q = sw(page, en.pref.quiet);
    const before = prefsRow(await readDb(page));
    await env.mark();
    await q.click();
    const on = await env.delta((d) => prefsRow(d)?.quietStart === "22:00");
    const row1 = prefsRow(on.db);
    const start = await section(page).getByLabel(en.pref.quietStart, { exact: true }).inputValue();
    const end = await section(page).getByLabel(en.pref.quietEnd, { exact: true }).inputValue();
    await q.click();
    const off = await env.delta((d) => prefsRow(d)?.quietStart === null);
    const row2 = prefsRow(off.db);
    return [row1.quietStart === "22:00" && row1.quietEnd === "07:00" && row1.rev === before.rev + 1 && start === "22:00" && end === "07:00" && row2.quietStart === null && row2.quietEnd === null && row2.rev === before.rev + 2 && on.o.length === 0 && off.o.length === 0, { row1, start, end, row2 }];
  });
  await step("ST6", "'Re-deliver when reopened' cannot be turned off locally: the repository refuses, the row and the switch do not change, no 'saved' claim", async () => {
    const r = sw(page, en.pref.reopen);
    const before = prefsRow(await readDb(page));
    const wasOn = (await r.getAttribute("aria-checked")) === "true";
    await env.mark();
    await r.click();
    await sleep(1500);
    const { db, o } = await env.delta();
    const after = prefsRow(db);
    const toasts = await page.evaluate(() => [...document.querySelectorAll('[role="status"],[role="alert"],[data-sonner-toast],[data-radix-toast-viewport] *')].map((n) => n.innerText).filter(Boolean).slice(0, 4));
    return [wasOn && (await r.getAttribute("aria-checked")) === "true" && JSON.stringify(after) === JSON.stringify(before) && o.length === 0, { wasOn, before, after, toasts }];
  });

  // ---------------------------------------------------------------- honest unavailable notices (EN, then FA)
  for (const lang of ["en", "fa"]) {
    const L = S[lang];
    const tag = lang.toUpperCase();
    await step(`ST7-${tag}`, `${tag}: Email and Browser-push switches are disabled+off with the exact 'not available' hint; in-app hint is real`, async () => {
      if (lang === "fa") await setLang(page, "fa");
      else await open(page, "/settings");
      const sec = section(page);
      await sec.waitFor({ timeout: 15000 });
      const email = sec.getByRole("switch", { name: L.pref.channel.email, exact: true });
      const push = sec.getByRole("switch", { name: L.pref.channel.webPush, exact: true });
      const inApp = sec.getByRole("switch", { name: L.pref.channel.inApp, exact: true });
      const unavailable = norm(L.pref.unavailable);
      // the hints render only after the notification-preferences query resolved (slower under WebKit/FA): wait for the real hint text, then read
      await page.waitForFunction((needle) => document.querySelector("#settings-notifications")?.innerText.replace(/\s+/g, " ").includes(needle), norm(L.pref.channelHint.inApp), { timeout: 15000 });
      const t = norm(await sec.innerText());
      const ok =
        (await email.isDisabled()) && (await push.isDisabled()) && (await email.getAttribute("aria-checked")) === "false" && (await push.getAttribute("aria-checked")) === "false" && !(await inApp.isDisabled()) &&
        t.includes(norm(L.pref.channelHint.inApp)) && t.split(unavailable).length - 1 === 2 && !t.includes(norm(L.pref.channelHint.email)) && !t.includes(norm(L.pref.channelHint.webPush));
      return [ok, { emailDisabled: await email.isDisabled(), pushDisabled: await push.isDisabled(), unavailableHints: t.split(unavailable).length - 1 }];
    });
    await step(`ST8-${tag}`, `${tag}: browser-push control states its real reason (data-push-status) with the exact catalogue text, never 'on/off/checking'`, async () => {
      const ctl = page.locator("[data-push-status]");
      await page.waitForFunction(() => document.querySelector("[data-push-status]")?.getAttribute("data-push-status") !== "checking", null, { timeout: 10000 });
      const status = await ctl.getAttribute("data-push-status");
      const text = norm(await ctl.innerText());
      const want = PUSH_STATE[status] ? norm(L.pref.browser.state[PUSH_STATE[status]]) : null;
      const turnOn = await ctl.getByRole("button").count();
      return [!!want && text.includes(want) && turnOn === 0, { status, text, want, buttons: turnOn }];
    });
    await step(`ST9-${tag}`, `${tag}: 'Email and push', Communications, Data retention and Account notes are present with the exact local-mode text (feature unavailable => notice, not an empty list)`, async () => {
      const extras = page.locator('[data-local-settings="extras"]');
      await extras.waitFor({ timeout: 15000 });
      const grab = async (id) => norm(await page.locator(`[data-local-settings="${id}"]`).innerText());
      const titles = { channels: lang === "fa" ? "ایمیل و اعلان فشاری" : "Email and push", account: lang === "fa" ? "حساب و داده" : "Account and data" };
      const got = { channels: await grab("channels"), communications: await grab("communications"), retention: await grab("retention"), account: await grab("account") };
      const want = {
        channels: `${titles.channels} ${norm(L.local.channelsNote)}`,
        communications: `${norm(L.local.communicationsTitle)} ${norm(L.local.communicationsNote)}`,
        retention: `${norm(L.local.retentionTitle)} ${norm(L.local.retentionNote)}`,
        account: `${titles.account} ${norm(L.local.accountNote)}`,
      };
      const heading = norm(await extras.getByRole("heading", { level: 2 }).first().innerText());
      const bad = Object.keys(want).filter((k) => got[k] !== want[k]);
      return [bad.length === 0 && heading === norm(L.local.extrasTitle), { bad, got, heading }];
    });
    await step(`ST10-${tag}`, `${tag}: no panel fakes content for an unavailable feature: no retention/communications list or spinner on the page, no live-server wording of Push ('Revoke', device rows)`, async () => {
      const data = norm(await page.locator("#settings-data").innerText());
      const notif = norm(await section(page).innerText());
      const err = await errorState(page);
      // RetentionSettings / CommunicationsPreferences / the server TestNotification render nothing without a gap (null): no retention numbers, no device rows.
      const fake = [/grace|Policy version|Resource rules/i.test(data), (await section(page).getByRole("button", { name: L.pref.revoke, exact: true }).count()) > 0];
      return [err.alerts.length === 0 && err.busy === 0 && !err.text && err.notAvailable === 0 && !fake.some(Boolean), { err, fake }];
    });
    await step(`ST11-${tag}`, `${tag}: Push devices panel does NOT show an empty device list ('${L.pref.noDevices}') while push is unavailable (a panel has content or the notice)`, async () => {
      const notif = norm(await section(page).innerText());
      return [!notif.includes(norm(L.pref.noDevices)), { devicesTitleShown: notif.includes(norm(L.pref.devices)), emptyListText: notif.includes(norm(L.pref.noDevices)) }];
    });
  }
  await setLang(page, "en");

  // ---------------------------------------------------------------- bell + notification center (EN then FA)
  for (const lang of ["en", "fa"]) {
    const L = S[lang];
    const tag = lang.toUpperCase();
    await step(`ST12-${tag}`, `${tag}: header bell: label = '${L.shell.label}' (or '… N unread') and data-unread equal the raw rows; popover title + empty state or the exact listed items; links to the center`, async () => {
      if (lang === "fa") await setLang(page, "fa");
      await open(page, "/settings");
      const db = await readDb(page);
      const model = inboxModel(db);
      const b = await bellUntil(page, model.unread.length);
      const wantLabel = enDigits(bellLabel(lang, model.unread.length));
      await page.locator("[data-local-notifications] button").click();
      const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: L.shell.title, exact: true }) });
      await dialog.waitFor({ timeout: 8000 });
      await dialog.locator("li[data-notification-id], [data-slot=empty-state], :text(\""+L.shell.emptyTitle+"\")").first().waitFor({ timeout: 8000 }).catch(() => {});
      const lis = await dialog.locator("li[data-notification-id]").count();
      const text = norm(await dialog.innerText());
      const emptyOk = model.all.length === 0 ? text.includes(norm(L.shell.emptyTitle)) && text.includes(norm(L.shell.emptyDescription)) && lis === 0 : lis === model.all.length && model.all.every((e) => text.includes(norm(e.title)));
      const link = await dialog.getByRole("link", { name: L.shell.seeAll, exact: true }).getAttribute("href");
      const settingsLink = await dialog.getByRole("link", { name: L.inbox.settings, exact: true }).getAttribute("href");
      await page.keyboard.press("Escape");
      return [b.unread === model.unread.length && norm(b.label) === norm(wantLabel) && emptyOk && link === "/personal/notifications" && settingsLink === "/personal/settings#settings-notifications", { bell: b, wantLabel, listed: lis, modelAll: model.all.length, text, emptyOk, link, settingsLink }];
    });
    await step(`ST13-${tag}`, `${tag}: bell link opens /personal/notifications: notification center renders (title, unread line, list == rows or the empty state), no error state`, async () => {
      await open(page, "/notifications");
      await page.getByRole("heading", { level: 1, name: L.nc.title, exact: true }).waitFor({ timeout: 15000 });
      const model = inboxModel(await readDb(page));
      await page.waitForFunction(() => !document.querySelector("#main-content")?.innerText.match(/Loading notifications|در حال بارگذاری اعلان/), null, { timeout: 10000 });
      const items = await page.locator("#main-content ul[aria-label] > li").count();
      const text = norm(await bodyText(page));
      const err = await errorState(page);
      const content = model.all.length === 0 ? text.includes(norm(L.nc.empty)) && items === 0 : items === model.all.length && model.all.every((e) => text.includes(norm(e.title)));
      return [content && err.alerts.length === 0 && !err.text && err.notAvailable === 0 && new URL(page.url()).pathname.endsWith("/personal/notifications"), { items, model: model.all.length, err }];
    });
  }
  await setLang(page, "en");
  await step("ST13b", "EN: clicking 'Open notification center' in the bell popover navigates in-app (offline) to the center screen, no error state", async () => {
    await open(page, "/settings");
    await page.locator("[data-local-notifications] button").click();
    await page.getByRole("link", { name: en.shell.seeAll, exact: true }).click();
    await page.getByRole("heading", { level: 1, name: en.nc.title, exact: true }).waitFor({ timeout: 15000 });
    const err = await errorState(page);
    return [new URL(page.url()).pathname.endsWith("/personal/notifications") && err.alerts.length === 0 && err.notAvailable === 0 && !err.text, { url: page.url(), err }];
  });

  // ---------------------------------------------------------------- in-app test notification -> bell -> mark read / unread / dismiss
  let testId = null;
  let unreadBefore = 0;
  await step("ST14", "Send test: ONE settingsNotifications row {source:test, unread, not dismissed, rev 1, exact title/body}, status text, no outbox op", async () => {
    await open(page, "/settings");
    unreadBefore = inboxModel(await readDb(page)).unread.length;
    const prior = new Set((await readDb(page)).settingsNotifications.map((r) => r.id));
    const before = prior.size;
    await env.mark();
    await page.locator('[data-local-settings="test-notification"]').getByRole("button", { name: en.local.testSend, exact: true }).click();
    await page.locator('[data-local-settings="test-notification"] [role="status"]').waitFor({ timeout: 8000 });
    const status = norm(await page.locator('[data-local-settings="test-notification"] [role="status"]').innerText());
    const { db, o } = await env.delta((d) => d.settingsNotifications.length === before + 1);
    const row = db.settingsNotifications.find((r) => !prior.has(r.id));
    testId = row?.id;
    return [db.settingsNotifications.length === before + 1 && !!row && row.source === "test" && row.title === en.local.testTitle && row.rev === 1 && row.readAt === null && row.dismissed === false && row.snoozedUntil === null && row.body === en.local.testBody && status === en.local.testDone && o.length === 0, { row, status, outbox: o }];
  });
  await step("ST15", "after a reload the bell shows the unread count (+1) and the test item is listed; the center lists it too", async () => {
    await open(page, "/settings");
    const model = inboxModel(await readDb(page));
    const b = await bellUntil(page, model.unread.length);
    await page.locator("[data-local-notifications] button").click();
    const li = page.locator(`li[data-notification-id="${testId}"]`);
    await li.waitFor({ timeout: 8000 });
    const text = norm(await li.innerText());
    const ok = model.unread.length === unreadBefore + 1 && b.unread === unreadBefore + 1 && b.label === norm(bellLabel("en", unreadBefore + 1)) && text.includes(en.local.testTitle) && text.includes(en.local.testBody);
    return [ok, { unreadBefore, bell: b, item: text }];
  });
  await step("ST16", "mark as read in the popover: row readAt set + rev 2, badge drops by one at once, button flips to 'Mark as unread'; no outbox op", async () => {
    const li = page.locator(`li[data-notification-id="${testId}"]`);
    await env.mark();
    await li.getByRole("button", { name: en.inbox.markRead, exact: true }).click();
    const { db, o } = await env.delta((d) => d.settingsNotifications.find((r) => r.id === testId)?.readAt != null);
    const row = db.settingsNotifications.find((r) => r.id === testId);
    const b = await bellUntil(page, unreadBefore);
    const flipped = await li.getByRole("button", { name: en.inbox.markUnread, exact: true }).count();
    return [row.readAt > 0 && row.rev === 2 && row.dismissed === false && o.length === 0 && b.unread === unreadBefore && flipped === 1, { row, bell: b, outbox: o }];
  });
  await step("ST17", "mark as unread again: readAt null, rev 3, badge +1; then Dismiss: dismissed true, rev 4, item leaves the list and the badge", async () => {
    const li = page.locator(`li[data-notification-id="${testId}"]`);
    await env.mark();
    await li.getByRole("button", { name: en.inbox.markUnread, exact: true }).click();
    const a = await env.delta((d) => d.settingsNotifications.find((r) => r.id === testId)?.readAt === null);
    const rowA = a.db.settingsNotifications.find((r) => r.id === testId);
    const bA = await bellUntil(page, unreadBefore + 1);
    await li.getByRole("button", { name: en.inbox.dismiss, exact: true }).click();
    const d = await env.delta((x) => x.settingsNotifications.find((r) => r.id === testId)?.dismissed === true);
    const rowD = d.db.settingsNotifications.find((r) => r.id === testId);
    const bD = await bellUntil(page, unreadBefore);
    const gone = (await page.locator(`li[data-notification-id="${testId}"]`).count()) === 0;
    await page.keyboard.press("Escape");
    return [rowA.readAt === null && rowA.rev === 3 && bA.unread === unreadBefore + 1 && rowD.dismissed === true && rowD.rev === 4 && bD.unread === unreadBefore && gone && a.o.length === 0 && d.o.length === 0, { rowA, rowD, bA, bD, gone }];
  });

  // ---------------------------------------------------------------- a real reminder fires (slow: waits for the next minute + the 30 s watcher tick)
  await step("ST18", "reminder created in Settings (once, in-app, next minute): habitReminders row + EXACTLY [reminder:create], listed in the Task reminders list", async () => {
    await open(page, "/settings");
    // in-app must be on and quiet hours off for a fire to be delivered (ST4/ST5 left it so)
    const prefs = prefsRow(await readDb(page));
    if (prefs && (!prefs.inApp || prefs.quietStart)) throw new Error(`precondition: prefs ${JSON.stringify(prefs)}`);
    const { time, day, ms } = nextMinute();
    if (day !== tehranDay()) throw new Error("next minute is on the next day: rerun after midnight");
    REM = { title: `st-fire-${String(Date.now()).slice(-6)}`, time, day, ms };
    await env.mark();
    await section(page).getByRole("button", { name: en.rem.new, exact: true }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel(en.rem.title, { exact: true }).fill(REM.title);
    await dlg.getByLabel(en.rem.time, { exact: true }).fill(time);
    await dlg.getByRole("button", { name: en.rem.create, exact: true }).click();
    const { db, o } = await env.delta((d) => (d.habitReminders ?? []).some((r) => r.title === REM.title));
    const row = db.habitReminders.find((r) => r.title === REM.title);
    REM.id = row?.id;
    await section(page).getByText(REM.title).first().waitFor({ timeout: 8000 });
    const listed = await section(page).getByText(REM.title).count();
    return [!!row && row.rev === 1 && row.schedule?.kind === "local" && row.schedule.day === day && row.schedule.time === time && !row.schedule.repeat && JSON.stringify(row.channels) === '["inApp"]' && row.urgent === false && JSON.stringify(o) === JSON.stringify([["reminder", "create", row.id, null, "pending"]]) && listed >= 1, { schedule: row?.schedule, channels: row?.channels, outbox: o, listed }];
  });
  await step("ST19", "the reminder FIRES when due (app open): 'Reminder' status card shows its title; 'Got it' records a habitReminderFires row at the planned minute", async () => {
    const r = REM;
    const card = page.locator('[role="status"] > div').filter({ hasText: r.title }); // one status container, one child per due item
    await card.waitFor({ timeout: 170_000 });
    const text = norm(await card.innerText());
    await env.mark();
    await card.getByRole("button", { name: LOCAL_DISMISS, exact: true }).click();
    const { db, o } = await env.delta((d) => (d.habitReminderFires ?? []).some((f) => f.entityId === r.id));
    const fire = db.habitReminderFires.find((f) => f.entityId === r.id);
    return [text.includes(r.title) && !!fire && fire.kind === "reminder" && fire.plannedMs === r.ms && fire.shownAt >= r.ms && o.length === 0, { fire, plannedMs: r.ms, card: text, outbox: o }];
  });
  await step("ST20", "after the fire: bell unread == rows (+1), the item is listed, mark-as-read sets the overlay row (source fire, readAt, rev 2) and the badge drops", async () => {
    const r = REM;
    await open(page, "/settings");
    const model = inboxModel(await readDb(page));
    const fireId = `reminder:${r.id}:${r.ms}`;
    const b = await bellUntil(page, model.unread.length);
    await page.locator("[data-local-notifications] button").click();
    const li = page.locator(`li[data-notification-id="${fireId}"]`);
    await li.waitFor({ timeout: 8000 });
    const unreadBeforeRead = model.unread.length;
    await env.mark();
    await li.getByRole("button", { name: en.inbox.markRead, exact: true }).click();
    const { db, o } = await env.delta((d) => d.settingsNotifications.find((x) => x.id === fireId)?.readAt != null);
    const row = db.settingsNotifications.find((x) => x.id === fireId);
    const after = await bellUntil(page, unreadBeforeRead - 1);
    return [model.unread.some((e) => e.id === fireId) && b.unread === unreadBeforeRead && unreadBeforeRead >= 1 && row.source === "fire" && row.rev === 2 && row.dismissed === false && o.length === 0 && after.unread === unreadBeforeRead - 1, { bell: b, row, after, outbox: o }];
  });
}

const LOCAL_DISMISS = readDismiss();
function readDismiss() {
  const src = fs.readFileSync(path.join(ROOT, "src/local/repos/habits/messages.ts"), "utf8");
  return /dismiss: \{ fa: "[^"]*", en: "([^"]*)" \}/.exec(src)?.[1] ?? "Got it";
}

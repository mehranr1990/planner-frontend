/* Coverage gaps: language and calendar (SETTINGS) and the focus timer (FOCUS_SETTINGS). */
import { describe, expect, it } from "vitest";
import { PLANNER_KEY, PREFS_KEY, readPlannerSettings, readPreferences } from "@/local/boot/prefs";
import { DEFAULT_PLANNER_SETTINGS, type PlannerSettings } from "@/features/planner-settings/planner-settings";
import { defaultPreferences, preferencesForLocale, type Preferences } from "@/features/preferences/preferences-store";
import { createAccount, createDevice, rest, type Device } from "./device";

const prefs = (device: Device) => {
  const { locale, calendar, direction } = readPreferences(device.settings);
  return { locale, calendar, direction };
};
const focus = (device: Device) => readPlannerSettings(device.settings).focus;
const setPrefs = (device: Device, patch: Partial<Preferences>) => device.settings.setItem(PREFS_KEY, JSON.stringify({ ...readPreferences(device.settings), ...patch }));
const setFocus = (device: Device, patch: Partial<PlannerSettings["focus"]>) => {
  const now = readPlannerSettings(device.settings);
  device.settings.setItem(PLANNER_KEY, JSON.stringify({ ...now, focus: { ...now.focus, ...patch } }));
};
/** What the app's provider writes on its first load. */
const boot = (device: Device) => {
  device.settings.setItem(PREFS_KEY, JSON.stringify(defaultPreferences));
  device.settings.setItem(PLANNER_KEY, JSON.stringify(DEFAULT_PLANNER_SETTINGS));
};
const synced = async (device: Device) => {
  const report = await device.run();
  expect(report.state).toBe("synced");
  expect((await device.engine.status()).conflicts).toBe(0);
};

describe("settings", () => {
  it("first upload, a second device, edits both ways and an untouched focus timer", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    boot(a);
    setPrefs(a, { ...preferencesForLocale("en"), calendar: "jalali" });
    setFocus(a, { focusMinutes: 50, autoStartNext: true, dailyGoalMinutes: 120 });
    await a.turnOn();
    await synced(a);

    const b = await createDevice(account);
    boot(b);
    await b.turnOn();
    await b.run();
    // Its default language differs from the account's: the person is asked, nothing gives way on its own.
    expect((await b.engine.status()).conflicts).toBe(1);
    expect(prefs(b).locale).toBe("fa");
    await b.engine.resolve((await b.engine.listRecovery())[0]!.id, "theirs");
    await synced(b);
    expect(prefs(b)).toEqual(prefs(a));
    expect(focus(b)).toEqual(focus(a));

    setPrefs(b, preferencesForLocale("fa"));
    setFocus(b, { shortBreakMinutes: 10, cyclesBeforeLongBreak: 6, longBreakMinutes: 30 });
    await synced(b);
    await synced(a);
    expect(prefs(a)).toEqual({ locale: "fa", calendar: "jalali", direction: "rtl" });
    expect(focus(a)).toEqual(focus(b));

    // A different field on each device merges without a question.
    setPrefs(a, { calendar: "gregorian" });
    setPrefs(b, { locale: "en", direction: "ltr" });
    await synced(a);
    await synced(b);
    await synced(a);
    expect(prefs(a)).toEqual({ locale: "en", calendar: "gregorian", direction: "ltr" });
    expect(prefs(b)).toEqual(prefs(a));
  });

  it("a brand new device with nothing stored takes the account's choice; a lost response is not sent twice", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    boot(a);
    setPrefs(a, { calendar: "gregorian" });
    setFocus(a, { focusMinutes: 90 });
    await a.turnOn();
    a.state.fault = "drop-push-response";
    await a.run();
    await synced(a);
    const server = (await rest(account, "GET", "me/settings")) as unknown as { locale: string; preferredCalendar: string };
    expect([server.locale, server.preferredCalendar]).toEqual(["fa", "GREGORIAN"]);

    const b = await createDevice(account);
    await b.turnOn();
    await synced(b);
    expect(prefs(b)).toEqual(prefs(a));
    expect(focus(b)).toEqual(focus(a));
  });

  it("the same field changed on both devices asks, and keeps both", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    boot(a);
    setFocus(a, { focusMinutes: 45 });
    await a.turnOn();
    await synced(a);
    const b = await createDevice(account);
    boot(b);
    await b.turnOn();
    await synced(b);
    setFocus(a, { focusMinutes: 50 });
    setFocus(b, { focusMinutes: 90 });
    await synced(a);
    await b.run();
    expect((await b.engine.status()).conflicts).toBe(1);
    expect(focus(b).focusMinutes).toBe(90);
    const [entry] = await b.engine.listRecovery();
    await b.engine.resolve(entry!.id, "theirs");
    await synced(b);
    expect(focus(b).focusMinutes).toBe(50);
  });

  it("a week-start or time-zone write alone never flips this device's language", async () => {
    const account = await createAccount();
    await rest(account, "GET", "me/settings"); // creates the row, revision 1
    await rest(account, "PATCH", "me/settings", { timezone: "Europe/London" }, { "If-Match": '"1"' });
    const a = await createDevice(account);
    boot(a);
    await a.turnOn();
    await a.run();
    expect(prefs(a)).toEqual({ locale: "fa", calendar: "jalali", direction: "rtl" });
  });
});

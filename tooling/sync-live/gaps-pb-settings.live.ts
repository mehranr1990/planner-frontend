/* Coverage gap settings-app: one CLIENT_RECORD per section, compared field by field between two devices. */
import { describe, expect, it } from "vitest";
import { PLANNER_KEY, PREFS_KEY, readPlannerSettings, readPreferences } from "@/local/boot/prefs";
import { DEFAULT_PLANNER_SETTINGS, type PlannerSettings } from "@/features/planner-settings/planner-settings";
import { defaultPreferences } from "@/features/preferences/preferences-store";
import { createAccount, createDevice, type Device } from "./device";

const boot = (device: Device) => {
  device.settings.setItem(PREFS_KEY, JSON.stringify(defaultPreferences));
  device.settings.setItem(PLANNER_KEY, JSON.stringify(DEFAULT_PLANNER_SETTINGS));
};
const planner = (device: Device) => readPlannerSettings(device.settings);
const prefs = (device: Device) => readPreferences(device.settings);
const setPlanner = (device: Device, patch: Partial<PlannerSettings>) => device.settings.setItem(PLANNER_KEY, JSON.stringify({ ...planner(device), ...patch }));
const setPrefs = (device: Device, patch: object) => device.settings.setItem(PREFS_KEY, JSON.stringify({ ...prefs(device), ...patch }));
const synced = async (device: Device) => {
  const report = await device.run();
  expect(report.state, JSON.stringify(await device.engine.status())).toBe("synced");
  expect((await device.engine.status()).conflicts).toBe(0);
};

const CHOSEN: Partial<PlannerSettings> = {
  modules: { ...DEFAULT_PLANNER_SETTINGS.modules, [Object.keys(DEFAULT_PLANNER_SETTINGS.modules)[0]!]: false },
  week: { weekStartsOn: 0, workDays: [0, 1, 2], halfDays: [3], weekendDays: [5, 6] },
  workHours: { start: "08:30", end: "16:00" },
  planning: { rollover: "keep", defaultDurationMinutes: 45, defaultEnergy: "high" },
  weeklyReview: { weekday: 5, time: "09:15" },
  privacy: { journalLock: true, financeLock: true },
  insights: { protectedFocus: { start: "09:00", end: "12:00" }, estimateBuffers: { design: 50 } },
};

describe("app settings", () => {
  it("every section reaches a second device and edits travel both ways", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    boot(a);
    setPlanner(a, CHOSEN);
    setPrefs(a, { digits: "latn", currency: "rial" });
    await a.turnOn();
    await synced(a);

    const b = await createDevice(account);
    boot(b);
    await b.turnOn();
    await synced(b);
    expect(planner(b)).toEqual(planner(a));
    expect(prefs(b)).toEqual(prefs(a));

    // Different sections on each side never ask; a section back to its default is sent too.
    setPlanner(b, { workHours: DEFAULT_PLANNER_SETTINGS.workHours, insights: DEFAULT_PLANNER_SETTINGS.insights });
    setPrefs(b, { currency: "toman" });
    setPlanner(a, { privacy: { journalLock: false, financeLock: true } });
    await synced(b);
    await synced(a);
    await synced(b);
    expect(planner(a)).toEqual(planner(b));
    expect(planner(a).workHours).toEqual(DEFAULT_PLANNER_SETTINGS.workHours);
    expect(planner(a).insights).toEqual(DEFAULT_PLANNER_SETTINGS.insights);
    expect(prefs(a)).toEqual(prefs(b));
    expect(prefs(a).currency).toBe("toman");
    // Nothing secret exists in what was sent.
    expect(a.pushes.join("")).not.toMatch(/pin|biometric/i);
  });

  it("two devices that chose the same section offline: the second is asked", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    boot(a);
    boot(b);
    setPlanner(a, { workHours: { start: "07:00", end: "15:00" } });
    setPlanner(b, { workHours: { start: "10:00", end: "18:00" } });
    await a.turnOn();
    await synced(a);
    await b.turnOn();
    await b.run();
    await b.run();
    expect((await b.engine.status()).conflicts).toBe(1);
    expect(planner(b).workHours.start).toBe("10:00");
    await b.engine.resolve((await b.engine.listRecovery())[0]!.id, "theirs");
    await synced(b);
    expect(planner(b)).toEqual(planner(a));
  });
});

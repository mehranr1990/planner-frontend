import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlannerNotification } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createHabitsSlots, createReminderDelivery } from "../habits";
import type { DueItem } from "../habits/reminder-schedule";
import { makeRepoContext } from "../shared/context";
import { createSettingsSlots, createTestNotification, isQuietNow, shouldDeliverInApp, splitDueByPreferences, suppressDue } from "./index";

const NOW_MS = Date.parse("2026-10-13T11:05:00Z");
let now = "2026-10-13T14:35:00+03:30";
let nowMs = NOW_MS;
let counter = 0;
let tick = 0;
let db: LocalDb;

const ctx = () => makeRepoContext({ today: () => "2026-10-13", now: () => now, clock: () => nowMs + ++tick, newId: () => `id-${++tick}` });
const slots = (target = db) => createSettingsSlots(target, ctx());
const reminders = () => createHabitsSlots(db, ctx()).reminders;

async function fireOf(title: string, plannedMs: number, urgent = false): Promise<DueItem> {
  const reminder = await reminders().create({ title, body: "b", taskId: null, schedule: { kind: "at", at: "2026-10-14T09:00:00+03:30" }, channels: ["inApp"], urgent });
  const item: DueItem = { kind: "reminder", id: reminder.id, title, body: "b", urgent, taskId: null, plannedAt: new Date(plannedMs).toISOString(), plannedMs, late: false };
  return item;
}
const ack = (items: DueItem[]) => createReminderDelivery(db, ctx()).acknowledge(items);
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof RepositoryError ? error.code : String(error);
  }
};

beforeEach(async () => {
  counter += 1;
  tick = 0;
  now = "2026-10-13T14:35:00+03:30";
  nowMs = NOW_MS;
  db = await openLocalDb(`acct-settings-${counter}`);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("notification preferences (local)", () => {
  it("serves in-app only: defaults, available, no push key, no modules", async () => {
    expect(await slots().notifications.preferences()).toEqual({
      channels: { inApp: true, email: false, webPush: false },
      available: ["inApp"],
      reactivateOnReopen: true,
      quietStart: null,
      quietEnd: null,
      pushPublicKey: null,
      modules: null,
    });
  });

  it("stores the in-app switch and quiet hours, device-locally (no outbox op)", async () => {
    const { notifications } = slots();
    expect((await notifications.updatePreferences({ channels: { inApp: false } })).channels.inApp).toBe(false);
    const quiet = await notifications.updatePreferences({ quietStart: "22:00", quietEnd: "07:00" });
    expect([quiet.quietStart, quiet.quietEnd, quiet.channels.inApp]).toEqual(["22:00", "07:00", false]);
    expect(await slots().notifications.preferences()).toEqual(quiet);
    expect((await notifications.updatePreferences({ quietStart: null, quietEnd: null })).quietStart).toBeNull();
    expect(await listOutbox(db)).toEqual([]);
  });

  it("refuses what needs an account and a server, and invalid quiet hours, writing nothing", async () => {
    const { notifications } = slots();
    await notifications.updatePreferences({ quietStart: "22:00", quietEnd: "07:00" });
    const before = await db.table("settingsNotificationPrefs").toArray();
    expect(await code(notifications.updatePreferences({ channels: { email: true } }))).toBe("unsupported");
    expect(await code(notifications.updatePreferences({ channels: { webPush: true } }))).toBe("unsupported");
    expect(await code(notifications.updatePreferences({ reactivateOnReopen: false }))).toBe("unsupported");
    expect(await code(notifications.updatePreferences({ modules: { personal: { inApp: true, email: true, webPush: true } } }))).toBe("unsupported");
    expect(await code(notifications.updatePreferences({ quietStart: "25:00", quietEnd: "07:00" }))).toBe("invalid");
    expect(await code(notifications.updatePreferences({ quietStart: "08:00", quietEnd: "08:00" }))).toBe("invalid");
    expect(await code(notifications.updatePreferences({ quietStart: null }))).toBe("invalid");
    expect(await db.table("settingsNotificationPrefs").toArray()).toEqual(before);
  });

  it("has no push devices and refuses to register or revoke one", async () => {
    const { notifications } = slots();
    expect(await notifications.pushDevices()).toEqual([]);
    expect(await code(notifications.registerPushDevice({ endpoint: "https://x", keys: { auth: "a", p256dh: "b" }, label: null }))).toBe("unsupported");
    expect(await code(notifications.revokePushDevice({ id: "d", revision: 1, label: null, host: "x", createdAt: "" }))).toBe("unsupported");
  });
});

describe("in-app inbox (local)", () => {
  it("lists the delivered reminder fires newest first, with a task link", async () => {
    const a = await fireOf("Older", NOW_MS - 7_200_000);
    const b = await fireOf("Newer", NOW_MS - 60_000);
    await ack([a, b]);
    const list = await slots().notifications.list("all");
    expect(list.map((n) => [n.title, n.read, n.revision, n.body])).toEqual([["Newer", false, 1, "b"], ["Older", false, 1, "b"]]);
    expect(list[0]!.scheduledAt).toBe(new Date(NOW_MS - 60_000).toISOString());
    expect(await slots().notifications.unreadCount()).toBe(2);
    expect(await listOutbox(db).then((ops) => ops.filter((op) => op.entityType.startsWith("settings")))).toEqual([]);
  });

  it("marks read / unread, counts, filters, and dismisses", async () => {
    await ack([await fireOf("One", NOW_MS - 1000), await fireOf("Two", NOW_MS - 2000)]);
    const { notifications } = slots();
    const [one, two] = await notifications.list("all");
    const read = await notifications.setRead(one!, true);
    expect([read.read, read.revision]).toEqual([true, 2]);
    expect(await notifications.unreadCount()).toBe(1);
    expect((await notifications.list("unread")).map((n) => n.title)).toEqual(["Two"]);
    expect((await notifications.setRead(read, false)).read).toBe(false);
    await notifications.dismiss((await notifications.get(two!.id)));
    expect((await notifications.list("all")).map((n) => n.title)).toEqual(["One"]);
    expect(await code(notifications.get(two!.id))).toBe("not-found");
  });

  it("snoozes until an instant, then it returns unread; rejects a past instant", async () => {
    await ack([await fireOf("Later", NOW_MS - 1000)]);
    const { notifications } = slots();
    const [item] = await notifications.list("all");
    const read = await notifications.setRead(item!, true);
    expect(await code(notifications.snooze(read, new Date(NOW_MS - 5000).toISOString()))).toBe("invalid");
    expect(await code(notifications.snooze(read, "nonsense"))).toBe("invalid");
    await notifications.snooze(read, new Date(NOW_MS + 3_600_000).toISOString());
    expect(await notifications.list("all")).toEqual([]);
    expect(await notifications.unreadCount()).toBe(0);
    nowMs = NOW_MS + 7_200_000;
    const back = await slots().notifications.list("all");
    expect(back.map((n) => [n.title, n.read])).toEqual([["Later", false]]);
  });

  it("refuses a stale revision and a missing notification, writing nothing", async () => {
    await ack([await fireOf("Race", NOW_MS - 1000)]);
    const { notifications } = slots();
    const [item] = await notifications.list("all");
    await notifications.setRead(item!, true);
    expect(await code(notifications.setRead(item!, false))).toBe("conflict");
    expect(await code(notifications.dismiss(item!))).toBe("conflict");
    expect((await notifications.get(item!.id)).read).toBe(true);
    const ghost: PlannerNotification = { ...item!, id: "reminder:none:1" };
    expect(await code(notifications.setRead(ghost, true))).toBe("not-found");
  });

  it("two connections racing the same revision: exactly one wins", async () => {
    await ack([await fireOf("Dual", NOW_MS - 1000)]);
    const [item] = await slots().notifications.list("all");
    const other = await openLocalDb(`acct-settings-${counter}`);
    const results = await Promise.all([
      code(slots().notifications.setRead(item!, true)),
      code(slots(other).notifications.dismiss(item!)),
    ]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "conflict")).toHaveLength(1);
    other.close();
  });

  it("a deleted reminder's delivery leaves the inbox", async () => {
    const item = await fireOf("Gone", NOW_MS - 1000);
    await ack([item]);
    await reminders().remove((await reminders().list())[0]!);
    expect(await slots().notifications.list("all")).toEqual([]);
  });

  it("test notifications appear in the inbox, are unread, and need in-app on", async () => {
    const id = await createTestNotification(db, ctx(), { title: "Test", body: "In-app" });
    const [item] = await slots().notifications.list("unread");
    expect([item!.id, item!.title, item!.body, item!.taskId]).toEqual([id, "Test", "In-app", null]);
    await slots().notifications.updatePreferences({ channels: { inApp: false } });
    await expect(createTestNotification(db, ctx(), { title: "T", body: null })).rejects.toThrow();
  });

  it("the center serves the Personal source only, over the same inbox", async () => {
    await ack([await fireOf("Center", NOW_MS - 1000)]);
    const { notificationCenter, notifications } = slots();
    const page = await notificationCenter.list({});
    expect(page).toMatchObject({ next: null, unreadCount: 1, truncated: false });
    expect(page.items[0]).toMatchObject({ sourceKind: "PERSONAL", title: "Center", unread: true, state: "UNREAD" });
    expect((await notificationCenter.list({ sourceKind: "PROJECT" })).items).toEqual([]);
    expect(notificationCenter.canMarkRead(page.items[0]!)).toBe(true);
    await notificationCenter.markRead(page.items[0]!);
    expect(await notifications.unreadCount()).toBe(0);
    expect((await notificationCenter.list({ unread: true })).items).toEqual([]);
  });
});

describe("in-app gate (quiet hours / in-app off)", () => {
  const prefs = (quietStart: string | null, quietEnd: string | null, inApp = true) => ({ inApp, quietStart, quietEnd });
  it("quiet window incl. across midnight; urgent passes", () => {
    expect(isQuietNow(prefs("22:00", "07:00"), "2026-10-13T23:30:00+03:30")).toBe(true);
    expect(isQuietNow(prefs("22:00", "07:00"), "2026-10-13T06:59:00+03:30")).toBe(true);
    expect(isQuietNow(prefs("22:00", "07:00"), "2026-10-13T07:00:00+03:30")).toBe(false);
    expect(isQuietNow(prefs("09:00", "17:00"), "2026-10-13T12:00:00+03:30")).toBe(true);
    expect(isQuietNow(prefs("09:00", "17:00"), "2026-10-13T17:00:00+03:30")).toBe(false);
    expect(isQuietNow(prefs(null, null), "2026-10-13T12:00:00+03:30")).toBe(false);
    expect(shouldDeliverInApp(prefs("22:00", "07:00"), { urgent: true }, "2026-10-13T23:30:00+03:30")).toBe(true);
    expect(shouldDeliverInApp(prefs("22:00", "07:00"), { urgent: false }, "2026-10-13T23:30:00+03:30")).toBe(false);
    expect(shouldDeliverInApp(prefs(null, null, false), { urgent: true }, "2026-10-13T12:00:00+03:30")).toBe(false);
    expect(shouldDeliverInApp(undefined, { urgent: false }, "2026-10-13T12:00:00+03:30")).toBe(true);
  });

  it("held items are recorded shown+suppressed in one write: never listed, never re-fired, no outbox", async () => {
    now = "2026-10-13T23:30:00+03:30";
    await slots().notifications.updatePreferences({ quietStart: "22:00", quietEnd: "07:00" });
    const calm = await fireOf("Calm", NOW_MS - 1000);
    const urgent = await fireOf("Urgent", NOW_MS - 500, true);
    const { show, held } = await splitDueByPreferences(db, ctx(), [calm, urgent]);
    expect(show.map((i) => i.title)).toEqual(["Urgent"]);
    expect(held.map((i) => i.title)).toEqual(["Calm"]);
    await suppressDue(db, ctx(), held);
    await ack(show);
    expect((await slots().notifications.list("all")).map((n) => n.title)).toEqual(["Urgent"]);
    expect(await db.table("habitReminderFires").count()).toBe(2);
    expect((await listOutbox(db)).filter((op) => op.entityType.startsWith("settings"))).toEqual([]);
  });

  it("a failing suppression writes neither the fire nor the overlay", async () => {
    const item = await fireOf("Atomic", NOW_MS - 1000);
    const bad = { ...item, plannedMs: Symbol("x") as unknown as number }; // a template string over a Symbol throws mid-write
    await expect(suppressDue(db, ctx(), [item, bad])).rejects.toBeTruthy();
    expect(await db.table("habitReminderFires").count()).toBe(0);
    expect(await db.table("settingsNotifications").count()).toBe(0);
  });
});

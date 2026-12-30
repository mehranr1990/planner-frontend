/* A habit's type or unit changes: days logged before keep what they meant, on every device and in the cloud. */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import type { Habit } from "@/data/domain";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { entryDays, recordedEntry, targetOn } from "@/local/repos/habits/entries";
import { toHabit, type HabitRow } from "@/local/repos/habits/rows";
import { createAccount, createDevice, rest, type Account, type Device } from "./device";

type Row = Record<string, unknown>;
const today = getPlannerToday();
const day = (back: number) => addDaysToDay(today, -back);

const synced = async (device: Device) => {
  let report = await device.run();
  for (let i = 0; i < 3 && report.state === "pending"; i++) report = await device.run();
  expect(report.state, JSON.stringify({ status: await device.engine.status(), recovery: await device.engine.listRecovery(), ops: await device.db.table("syncOps").toArray() })).toBe("synced");
};
const habitOf = async (device: Device, id: string) => toHabit((await device.db.table("habits").get(id)) as HabitRow);
/** What a person sees of each logged day: the amount and what it was counted against. */
const days = (habit: Habit) =>
  Object.fromEntries(
    entryDays(habit).map((d) => {
      const entry = recordedEntry(habit, d)!;
      const target = targetOn(habit, d);
      const counted = entry.kind === "CHECKBOX" || entry.kind === "QUANTITY";
      return [d, [entry.kind, entry.value, counted && target ? `${target.amount} ${target.label || target.unit}` : null]];
    }),
  );
const seen = async (device: Device, id: string) => days(await habitOf(device, id));
const cloudHabit = async (account: Account, title: string) => ((await rest(account, "GET", "habits?limit=100")) as unknown as { items: Row[] }).items.find((h) => h.title === title)!;
const cloudDays = async (account: Account, habitId: string) =>
  Object.fromEntries(
    ((await rest(account, "GET", `habits/${habitId}/entries?limit=100`)) as unknown as { items: Row[] }).items
      .filter((e) => e.state === "RECORDED")
      .map((e) => [e.localDate as string, [e.kind, e.value, (e.measure as Row | undefined)?.unit ?? null]]),
  );
const start = async (account: Account) => {
  const device = await createDevice(account);
  await device.turnOn();
  await synced(device);
  return device;
};
async function account() {
  const a = await createAccount();
  await rest(a, "GET", "me/settings");
  await rest(a, "PATCH", "me/settings", { timezone: "Asia/Tehran" }, { "If-Match": '"1"' });
  return a;
}
async function water(device: Device, title: string, unit: string) {
  const habit = await device.repos.habits.create({ title, target: { amount: 8, unit } });
  await device.db.table("habits").update(habit.id, { startDay: day(10) });
  await device.repos.habits.logAmount(habit.id, day(3), 3);
  await device.repos.habits.logAmount(habit.id, day(2), 8);
  return habit.id;
}

describe("a habit's type and unit change", () => {
  it("glasses to ml: past days stay glasses everywhere; a lost response; a log made meanwhile in the old unit; a new device", async () => {
    const me = await account();
    const a = await createDevice(me);
    const id = await water(a, "Water", "glasses");
    await a.turnOn();
    await synced(a);
    const b = await start(me);
    const before = await seen(a, id);
    expect(await seen(b, id)).toEqual(before);

    // B is away and logs two days in glasses.
    await b.repos.habits.logAmount(id, day(1), 5);
    await b.repos.habits.logAmount(id, today, 2);

    await a.repos.habits.update(id, { target: { amount: 2000, unit: "ml" } });
    expect(await seen(a, id)).toEqual(before);
    a.state.fault = "drop-push-response";
    await a.run().catch(() => undefined);
    await synced(a);
    const cloud = await cloudHabit(me, "Water");
    expect(cloud).toMatchObject({ unit: "ML", purpose: "WATER", type: "QUANTITY" });
    expect((await cloudDays(me, cloud.id as string))).toEqual({ [day(3)]: ["QUANTITY", "3", "GLASSES"], [day(2)]: ["QUANTITY", "8", "GLASSES"] });

    await synced(b);
    await synced(a);
    await synced(b);
    const want = { ...before, [day(1)]: ["QUANTITY", "5", "8 glasses"], [today]: ["QUANTITY", "2", "8 glasses"] };
    expect(await seen(a, id)).toEqual(want);
    expect(await seen(b, id)).toEqual(want);
    expect((await habitOf(b, id)).target).toMatchObject({ amount: 2000, unit: "ml" });
    expect((await cloudDays(me, cloud.id as string))[today]).toEqual(["QUANTITY", "2", "GLASSES"]);

    // A day logged after the change is in ml; an old day corrected stays in glasses.
    await a.repos.habits.logAmount(id, day(4), 500);
    await b.repos.habits.logAmount(id, day(3), 6);
    await synced(a);
    await synced(b);
    await synced(a);
    const after = { ...want, [day(4)]: ["QUANTITY", "500", "2000 ml"], [day(3)]: ["QUANTITY", "6", "8 glasses"] };
    expect(await seen(a, id)).toEqual(after);
    expect(await seen(b, id)).toEqual(after);
    expect((await cloudDays(me, cloud.id as string))[day(4)]).toEqual(["QUANTITY", "500", null]);
    expect((await cloudDays(me, cloud.id as string))[day(3)]).toEqual(["QUANTITY", "6", "GLASSES"]);

    // The cloud judges each day in its own measure, and water counts only millilitres.
    const stats = (await rest(me, "GET", `habits/${cloud.id}/stats?from=${day(5)}&to=${addDaysToDay(today, 1)}`)) as unknown as { days: Row[] };
    const outcome = Object.fromEntries(stats.days.map((d) => [d.localDate as string, [d.outcome, d.target]]));
    expect(outcome[day(2)]).toEqual(["COMPLETED", "8"]);
    expect(outcome[day(4)]).toEqual(["MISSED", "2000"]);
    const summary = (await rest(me, "GET", `habits/water-summary?from=${day(5)}&to=${addDaysToDay(today, 1)}`)) as unknown as Row;
    expect(summary.totalML).toBe("500");

    const c = await start(me);
    expect(await seen(c, id)).toEqual(after);
    expect((await habitOf(c, id)).target).toMatchObject({ amount: 2000, unit: "ml" });
    expect(c.pushes).toEqual([]);
    for (const device of [a, b, c]) expect(await device.engine.listRecovery()).toEqual([]);

    // Cleared and logged again: the current unit.
    await c.repos.habits.setDone(id, day(2), false);
    await synced(c);
    await c.repos.habits.logAmount(id, day(2), 250);
    await synced(c);
    await synced(a);
    expect((await seen(a, id))[day(2)]).toEqual(["QUANTITY", "250", "2000 ml"]);
    expect((await cloudDays(me, cloud.id as string))[day(2)]).toEqual(["QUANTITY", "250", null]);
  });

  it("checkbox to amount and back: done days stay plain done; changed again from the other device", async () => {
    const me = await account();
    const a = await createDevice(me);
    const habit = await a.repos.habits.create({ title: "Read" });
    await a.db.table("habits").update(habit.id, { startDay: day(10) });
    await a.repos.habits.setDone(habit.id, day(3), true);
    await a.turnOn();
    await synced(a);
    const b = await start(me);

    await a.repos.habits.update(habit.id, { target: { amount: 20, unit: "pages" } });
    await synced(a);
    await a.repos.habits.logAmount(habit.id, day(2), 12);
    await synced(a);
    await synced(b);
    const first = { [day(3)]: ["CHECKBOX", "1", null], [day(2)]: ["QUANTITY", "12", "20 pages"] };
    expect(await seen(b, habit.id)).toEqual(first);
    expect((await cloudHabit(me, "Read")).type).toBe("QUANTITY");

    await b.repos.habits.update(habit.id, { target: null });
    await b.repos.habits.setDone(habit.id, day(1), true);
    await synced(b);
    await synced(a);
    await synced(b);
    const second = { ...first, [day(1)]: ["CHECKBOX", "1", null] };
    expect(await seen(a, habit.id)).toEqual(second);
    expect(await seen(b, habit.id)).toEqual(second);
    expect((await cloudHabit(me, "Read")).type).toBe("CHECKBOX");
    const c = await start(me);
    expect(await seen(c, habit.id)).toEqual(second);
    for (const device of [a, b, c]) expect(await device.engine.listRecovery()).toEqual([]);
  });

  it("units the codes cannot spell, changed before Sync was ever on", async () => {
    const me = await account();
    const a = await createDevice(me);
    const id = await water(a, "آب", "لیوان");
    await a.repos.habits.update(id, { target: { amount: 30, unit: "صفحه" } });
    await a.repos.habits.logAmount(id, day(1), 25);
    const want = { [day(3)]: ["QUANTITY", "3", "8 لیوان"], [day(2)]: ["QUANTITY", "8", "8 لیوان"], [day(1)]: ["QUANTITY", "25", "30 صفحه"] };
    expect(await seen(a, id)).toEqual(want);
    await a.turnOn();
    await synced(a);
    const b = await start(me);
    expect(await seen(b, id)).toEqual(want);
    // And once more, now that both hold it.
    await b.repos.habits.update(id, { target: { amount: 2, unit: "فصل" } });
    await synced(b);
    await synced(a);
    await synced(b);
    expect(await seen(a, id)).toEqual(want);
    expect(await seen(b, id)).toEqual(want);
    expect((await habitOf(a, id)).target).toMatchObject({ amount: 2 });
    expect((await habitOf(a, id)).target!.label || (await habitOf(a, id)).target!.unit).toBe("فصل");
    for (const device of [a, b]) expect(await device.engine.listRecovery()).toEqual([]);
  });

  it("the same day counted in two units, and two different changes: questions, never a silent mix", async () => {
    const me = await account();
    const a = await createDevice(me);
    const id = await water(a, "Both", "glasses");
    await a.turnOn();
    await synced(a);
    const b = await start(me);
    await b.repos.habits.logAmount(id, today, 4);
    await a.repos.habits.update(id, { target: { amount: 2000, unit: "ml" } });
    await a.repos.habits.logAmount(id, today, 700);
    await synced(a);
    await b.run();
    await b.run();
    const [question] = await b.engine.listRecovery();
    expect(question, JSON.stringify(await b.db.table("syncOps").toArray())).toMatchObject({ kind: "conflict", type: "HABIT_ENTRY" });
    expect((await seen(b, id))[today]).toEqual(["QUANTITY", "4", "8 glasses"]);
    await b.engine.resolve(question!.id, "theirs");
    await synced(b);
    await synced(a);
    for (const device of [a, b]) expect((await seen(device, id))[today]).toEqual(["QUANTITY", "700", "2000 ml"]);
    expect(await b.engine.listRecovery()).toEqual([]);

    // The same again on a day after the change (both in ml), keeping this device's amount.
    await b.repos.habits.logAmount(id, day(1), 6);
    await a.repos.habits.logAmount(id, day(1), 900);
    await synced(a);
    await b.run();
    const [again] = await b.engine.listRecovery();
    await b.engine.resolve(again!.id, "mine");
    await synced(b);
    await synced(a);
    for (const device of [a, b]) expect((await seen(device, id))[day(1)]).toEqual(["QUANTITY", "6", "2000 ml"]);

    // Keeping an amount typed in the old unit: it stays in that unit.
    const other = await water(a, "Mine", "glasses");
    await synced(a);
    await synced(b);
    await b.repos.habits.logAmount(other, today, 4);
    await a.repos.habits.update(other, { target: { amount: 2000, unit: "ml" } });
    await a.repos.habits.logAmount(other, today, 700);
    await synced(a);
    await b.run();
    const [kept] = await b.engine.listRecovery();
    await b.engine.resolve(kept!.id, "mine");
    await synced(b);
    await synced(a);
    for (const device of [a, b]) expect((await seen(device, other))[today]).toEqual(["QUANTITY", "4", "8 glasses"]);
    expect((await cloudDays(me, (await cloudHabit(me, "Mine")).id as string))[today]).toEqual(["QUANTITY", "4", "GLASSES"]);

    // Two changes of unit at once.
    await a.repos.habits.update(id, { target: { amount: 3, unit: "bottles" } });
    await b.repos.habits.update(id, { target: { amount: 4, unit: "cups" } });
    await synced(a);
    await b.run();
    const [both] = await b.engine.listRecovery();
    expect(both).toMatchObject({ kind: "conflict", type: "HABIT" });
    await b.engine.resolve(both!.id, "theirs");
    await synced(b);
    await synced(a);
    for (const device of [a, b]) {
      expect((await habitOf(device, id)).target).toMatchObject({ amount: 3, unit: "bottles" });
      expect((await seen(device, id))[day(3)]).toEqual(["QUANTITY", "3", "8 glasses"]);
    }
  });

  const stats = async (who: Account, title: string) => {
    const habit = await cloudHabit(who, title);
    const result = (await rest(who, "GET", `habits/${habit.id}/stats?from=${day(8)}&to=${addDaysToDay(today, 1)}`)) as unknown as { days: Row[] };
    return Object.fromEntries(result.days.filter((d) => d.total !== "0").map((d) => [d.localDate as string, [d.outcome, d.total, d.target]]));
  };
  /** Raises the target through the cloud's API from a given day on, as the web does. */
  const retarget = async (who: Account, title: string, target: string, effectiveFrom: string) => {
    const habit = await cloudHabit(who, title);
    await rest(who, "PATCH", `habits/${habit.id}`, { target, effectiveFrom, confirmHistoricalChange: true }, { "If-Match": `"${habit.revision as number}"` });
  };

  it("a target raised before or after the unit change never re-judges or rewrites what was logged", async () => {
    const me = await account();
    const a = await createDevice(me);
    const habit = await a.repos.habits.create({ title: "Targets", target: { amount: 5, unit: "glasses" } });
    await a.db.table("habits").update(habit.id, { startDay: day(10) });
    await a.repos.habits.logAmount(habit.id, day(3), 5);
    await a.turnOn();
    await synced(a);
    await retarget(me, "Targets", "8", day(1));
    await synced(a);
    expect((await stats(me, "Targets"))[day(3)]).toEqual(["COMPLETED", "5", "5"]);

    await a.repos.habits.update(habit.id, { target: { amount: 2000, unit: "ml" } });
    await synced(a);
    expect(await cloudDays(me, (await cloudHabit(me, "Targets")).id as string)).toEqual({ [day(3)]: ["QUANTITY", "5", "GLASSES"] });
    expect((await stats(me, "Targets"))[day(3)]).toEqual(["COMPLETED", "5", "5"]);
    expect((await seen(a, habit.id))[day(3)]).toEqual(["QUANTITY", "5", "5 glasses"]);
    const b = await start(me);
    expect((await seen(b, habit.id))[day(3)]).toEqual(["QUANTITY", "5", "5 glasses"]);

    // The full ml target logged, then the ml target raised (from a later day): the logged amount stays.
    await a.repos.habits.logAmount(habit.id, day(2), 2000);
    await synced(a);
    await retarget(me, "Targets", "2500", today);
    await synced(a);
    await synced(b);
    await synced(a);
    const cloud = await cloudDays(me, (await cloudHabit(me, "Targets")).id as string);
    expect(cloud).toEqual({ [day(3)]: ["QUANTITY", "5", "GLASSES"], [day(2)]: ["QUANTITY", "2000", null] });
    expect((await stats(me, "Targets"))[day(2)]).toEqual(["COMPLETED", "2000", "2000"]);
    for (const device of [a, b]) expect(await device.engine.listRecovery()).toEqual([]);
  });

  it("checkbox to an amount with a blank unit and back keeps each day's meaning", async () => {
    const me = await account();
    const a = await createDevice(me);
    const habit = await a.repos.habits.create({ title: "Blank" });
    await a.db.table("habits").update(habit.id, { startDay: day(10) });
    await a.repos.habits.setDone(habit.id, day(3), true);
    await a.turnOn();
    await synced(a);
    const b = await start(me);
    await a.repos.habits.update(habit.id, { target: { amount: 20, unit: "" } });
    await a.repos.habits.logAmount(habit.id, day(2), 7);
    await synced(a);
    await synced(b);
    const want = { [day(3)]: ["CHECKBOX", "1", null], [day(2)]: ["QUANTITY", "7", "20 count"] };
    expect((await seen(b, habit.id))[day(3)]).toEqual(want[day(3)]);
    expect((await seen(b, habit.id))[day(2)]![1]).toBe("7");
    await b.repos.habits.update(habit.id, { target: null });
    await synced(b);
    await synced(a);
    for (const device of [a, b]) {
      expect((await seen(device, habit.id))[day(3)]).toEqual(want[day(3)]);
      expect((await seen(device, habit.id))[day(2)]![1]).toBe("7");
    }
    expect(await cloudDays(me, (await cloudHabit(me, "Blank")).id as string)).// The checkbox day keeps the measure it was stamped with when the habit became an amount.
    toEqual({ [day(3)]: ["CHECKBOX", "1", "COUNT"], [day(2)]: ["QUANTITY", "7", "COUNT"] });
  });

  it("a habit left stuck by the previous version (unit changed here, never sent) goes through with its history intact", async () => {
    const me = await account();
    const a = await createDevice(me);
    const id = await water(a, "Stuck", "glasses");
    await a.turnOn();
    await synced(a);
    // What the previous version left behind: the new target in the row and no per-day targets.
    const row = (await a.db.table("habits").get(id)) as Row;
    await a.db.table("habits").put({ ...row, target: { amount: 2000, unit: "ml", label: null }, rev: (row.rev as number) + 1 });
    await a.db.table("outbox").add({ entityType: "habit", entityId: id, op: "update", baseRev: row.rev, payload: { id }, createdAt: new Date().toISOString() } as never);
    await synced(a);
    expect((await cloudHabit(me, "Stuck")).unit).toBe("ML");
    const want = { [day(3)]: ["QUANTITY", "3", "8 glasses"], [day(2)]: ["QUANTITY", "8", "8 glasses"] };
    expect(await seen(a, id)).toEqual(want);
    expect(await cloudDays(me, (await cloudHabit(me, "Stuck")).id as string)).toEqual({ [day(3)]: ["QUANTITY", "3", "GLASSES"], [day(2)]: ["QUANTITY", "8", "GLASSES"] });
    const b = await start(me);
    expect(await seen(b, id)).toEqual(want);
  });
});

describe("the same number after a unit change", () => {
  it("logged again with no sync in between, it is sent in the new unit", async () => {
    const me = await account();
    const a = await createDevice(me);
    const habit = await a.repos.habits.create({ title: "Again", target: { amount: 8, unit: "pages" } });
    await a.db.table("habits").update(habit.id, { startDay: day(10) });
    await a.repos.habits.logAmount(habit.id, day(2), 8);
    await a.repos.habits.logAmount(habit.id, today, 8);
    await a.turnOn();
    await synced(a);
    const b = await start(me);

    await a.repos.habits.update(habit.id, { target: { amount: 10, unit: "minutes" } });
    await a.repos.habits.setDone(habit.id, today, false);
    await a.repos.habits.logAmount(habit.id, today, 8);
    await synced(a);
    await synced(b);
    await synced(a);
    const cloud = (await cloudHabit(me, "Again")).id as string;
    const entries = await cloudDays(me, cloud);
    expect(entries[day(2)]).toEqual(["QUANTITY", "8", "PAGES"]);
    expect(entries[today]![1]).toBe("8");
    expect(entries[today]![2]).not.toBe("PAGES");
    const stats = (await rest(me, "GET", `habits/${cloud}/stats?from=${day(2)}&to=${addDaysToDay(today, 1)}`)) as unknown as { days: Row[] };
    const targets = Object.fromEntries(stats.days.map((d) => [d.localDate as string, d.target]));
    expect([targets[day(2)], targets[today]]).toEqual(["8", "10"]);
    const c = await start(me);
    for (const device of [a, b, c]) expect(await seen(device, habit.id)).toEqual({ [day(2)]: ["QUANTITY", "8", "8 pages"], [today]: ["QUANTITY", "8", "10 minutes"] });
    const sent = a.pushes.length;
    await synced(a);
    expect(a.pushes.length).toBe(sent);
    for (const device of [a, b, c]) expect(await device.engine.listRecovery()).toEqual([]);
  });
});

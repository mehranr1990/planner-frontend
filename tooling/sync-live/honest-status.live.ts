import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock, getPlannerToday } from "@/data/clock";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createAccount, createDevice, type Device } from "./device";

/* After a real two-device exchange nothing may be listed as left behind, except the data that really stays. */

enableRealPlannerClock();
const today = getPlannerToday();
const left = async (d: Device) => {
  const s = await d.engine.status();
  return { unapplied: s.unapplied, unsupported: s.unsupported, unsent: s.unsent, differs: s.differs, stays: s.stays.map((x) => x.gap).sort() };
};

describe("honest status against the real server", () => {
  it("a normal exchange leaves only the open gaps, and they are named", async () => {
    const user = await createAccount();
    const a = await createDevice(user);
    await a.turnOn();
    await a.repos.tasks.create({ title: "Buy bread", date: today });
    await a.repos.projectCreate.create({ name: "House", key: "HSE", template: "kanban", startDate: today, endDate: addDaysToDay(today, 30) } as never);
    const project = (await a.db.table("projects").toArray())[0] as { id: string };
    const phase = (await a.db.table("projectPhases").where("projectId").equals(project.id).first()) as { id: string } | undefined;
    await a.repos.projectTasks.create(project.id, { title: "Paint", ...(phase ? { phaseId: phase.id } : {}), priority: "high" } as never);
    await a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null } });
    await a.repos.bills.recordPayment((await a.repos.bills.list(false))[0]!, today);
    for (let round = 0; round < 3; round++) await a.run();
    const b = await createDevice(user);
    await b.turnOn();
    for (let round = 0; round < 3; round++) await b.run();
    await a.run();
    for (const [name, d] of [["a", a], ["b", b]] as const) {
      const report = await left(d);
      console.log(name, JSON.stringify(report), JSON.stringify((await d.engine.status()).waiting.map((w) => w.reason)));
      expect(report).toMatchObject({ unapplied: [], unsupported: [], unsent: [], differs: [] });
    }
  });
});

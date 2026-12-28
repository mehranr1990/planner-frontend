import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock, getPlannerToday } from "@/data/clock";
import { readCloudOnly } from "@/local/sync/cloud-only";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createAccount, createDevice, rest } from "./device";

/* Written online, with no screen of its own here: both devices show it in the Sync screen. */

enableRealPlannerClock();
const today = getPlannerToday();

describe("read-only cloud data against the real server", () => {
  it("a Project comment and an evening review arrive on a second device and are shown", async () => {
    const user = await createAccount();
    const a = await createDevice(user);
    await a.turnOn();
    await a.repos.projectCreate.create({ name: "House", key: "HSE", template: "kanban", startDate: today, endDate: addDaysToDay(today, 30) } as never);
    for (let round = 0; round < 3; round++) await a.run();
    const { id } = (await a.db.table("projects").toArray())[0] as { id: string };
    await rest(user, "POST", `projects/${id}/comments`, { id: crypto.randomUUID(), body: "Ask the painter", target: { kind: "PROJECT", id } }, { "Idempotency-Key": crypto.randomUUID() });
    const goalId = crypto.randomUUID();
    const documentId = crypto.randomUUID();
    const post = (path: string, body: unknown) => rest(user, "POST", path, body, { "Idempotency-Key": crypto.randomUUID() });
    await post(`projects/${id}/goals`, { id: goalId, title: "Finish", horizon: "SHORT_TERM", timezone: "Asia/Tehran" });
    await post(`projects/${id}/documents`, { id: documentId, title: "Plan", body: "text" });
    await post(`projects/${id}/comments`, { id: crypto.randomUUID(), body: "On the goal", target: { kind: "GOAL", id: goalId } });
    await post(`projects/${id}/comments`, { id: crypto.randomUUID(), body: "On the document", target: { kind: "DOCUMENT", id: documentId } });
    await post("planning/reviews", { kind: "MORNING", localDate: today, reflection: "Start early" });
    await rest(user, "POST", "planning/reviews", { kind: "EVENING", localDate: today, reflection: "Slept early" }, { "Idempotency-Key": crypto.randomUUID() });
    const b = await createDevice(user);
    await b.turnOn();
    for (const d of [a, b]) {
      for (let round = 0; round < 3; round++) await d.run();
      expect((await readCloudOnly(d.db)).map((x) => [x.kind, x.about, x.text])).toEqual(
        expect.arrayContaining([
          ["PROJECT", "House", "Ask the painter"],
          ["GOAL", "Finish", "On the goal"],
          ["DOCUMENT", "Plan", "On the document"],
          ["MORNING", today, "Start early"],
          ["EVENING", today, "Slept early"],
        ]),
      );
      const status = await d.engine.status();
      expect({ unapplied: status.unapplied, unsupported: status.unsupported, differs: status.differs }).toEqual({ unapplied: [], unsupported: [], differs: [] });
      // Nothing of the week's review screen is touched by the daily one.
      expect(await d.db.table("reviewWeekly").count()).toBe(0);
    }
  });
});

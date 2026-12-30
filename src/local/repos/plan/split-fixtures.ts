/* Series as an app before schema v17 left them: a "this and following" split did not leave edited days out. */
import { expect } from "vitest";
import type { BlockRow, CalendarExtras } from "./rows";

const rule = (startDate: string) => ({ version: 1 as const, startDate, endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] as string[] });
const edit = (title: string, status?: "CANCELED") => ({ rev: 1, title, ...(status ? { status } : {}) });

function row(id: string, startDate: string, extras: Partial<CalendarExtras>): BlockRow {
  return {
    id, title: id, start: `${startDate}T05:30:00.000Z`, end: `${startDate}T06:00:00.000Z`, scope: "personal", kind: "event", calendarKind: "EVENT", calendarResourceId: id,
    calendarSchedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${startDate}T09:00`, localEnd: `${startDate}T09:30` },
    calendar: { description: null, status: "ACTIVE", createdAt: "2026-10-01T00:00:00.000Z", recurrence: rule(startDate), exceptions: {}, ...extras },
    rev: 1, updatedAt: 1,
  };
}

/** "old" split at the 16th into "next", that one at the 20th into "last"; "stopped" was canceled from the 16th. */
export const splitBeforeUpgrade = (): BlockRow[] => [
  row("old", "2026-10-13", {
    splitBefore: "2026-10-16T09:00",
    exceptions: {
      "2026-10-14T09:00": edit("before"),
      "2026-10-17T09:00": edit("in next"),
      "2026-10-18T09:00": edit("removed", "CANCELED"),
      "2026-10-19T09:00": edit("replaced"),
      "2026-10-21T09:00": edit("in last"),
    },
  }),
  row("next", "2026-10-16", { previousSeriesId: "old", splitBefore: "2026-10-20T09:00", exceptions: { "2026-10-19T09:00": edit("newer") } }),
  row("last", "2026-10-20", { previousSeriesId: "next" }),
  row("stopped", "2026-10-13", { splitBefore: "2026-10-16T09:00", exceptions: { "2026-10-17T09:00": edit("after the end") } }),
];

export function expectRepaired(rows: BlockRow[]): void {
  const by = Object.fromEntries(rows.map((r) => [r.id, r.calendar!]));
  const statuses = (id: string) => Object.fromEntries(Object.entries(by[id]!.exceptions).map(([key, e]) => [key.slice(8, 10), e.status ?? "ACTIVE"]));
  // Each edited day is shown once: the edit where the successor can leave that day out, else nothing extra.
  expect(by.next!.recurrence!.exclusionDates).toEqual(["2026-10-17", "2026-10-21"]);
  expect(by.last!.recurrence!.exclusionDates).toEqual(["2026-10-21"]);
  expect(statuses("old")).toEqual({ "14": "ACTIVE", "17": "ACTIVE", "18": "CANCELED", "19": "CANCELED", "21": "ACTIVE" });
  expect(statuses("next")).toEqual({ "19": "ACTIVE" });
  expect(statuses("stopped")).toEqual({ "17": "CANCELED" });
}

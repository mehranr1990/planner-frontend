import type { RequestInitFor } from "@/api/client";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { quickParse } from "@/features/tasks/domain/quick-parse";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { createLocalCaptureGap } from "../../repos/capture/capture-gap";
import { createLocalCalendarGap } from "../../repos/plan/calendar-gap";
import { createLocalPlanningGap } from "../../repos/plan/planning-gap";
import { createLocalNotesRepository } from "../../repos/notes";
import type { LocalRepoContext } from "../../repos/shared/context";
import { scopedGap } from "./capture-scoped-gap";

/*
 * What the Inbox screen's conversion dialog, processed-captures panel and voice-cleanup status read from
 * `useRepositories().personalGap`: the capture history + parse, and the target lists of every Personal destination
 * (tasks, notes, journal, events, reminders, Brain Dump pages). Mount it only around the Inbox screen.
 */
export function createLocalCapturePersonalGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  const gap = createLocalCaptureGap(db, ctx);
  const planning = createLocalPlanningGap(db, ctx) as unknown as Record<string, Record<string, unknown>>;
  const calendar = createLocalCalendarGap(db, ctx) as unknown as Record<string, Record<string, unknown>>;
  const notes = createLocalNotesRepository(db, ctx) as unknown as Record<string, Record<string, unknown>>;
  return scopedGap({
    captures: {
      ...gap.captures,
      // The on-device parser (the same one the Inbox rows use) stands in for the server's; the screens only read these fields.
      createParse: async (init: RequestInitFor<"/api/v1/capture/parse", "post">) => {
        const parsed = quickParse(init.body.text, ctx.today());
        return {
          version: 1 as const,
          rawText: init.body.text,
          title: parsed.title,
          scheduledDate: parsed.date ?? null,
          timezone: init.body.timezone ?? getPlannerTimeZone(),
          recognized: parsed.recognized.length > 0,
          serverNow: ctx.now(),
        };
      },
    },
    journal: gap.journal,
    reminders: gap.reminders,
    brainDump: gap.brainDump,
    taskRecords: { getAll: planning.taskRecords!.getAll },
    calendar: { getEvents: calendar.calendar!.getEvents },
    notes: { getAll: notes.notes!.getAll },
  });
}

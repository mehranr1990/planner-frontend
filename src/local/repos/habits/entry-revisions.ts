import type { Habit } from "@/data/domain";
import type { LocalDb } from "../../db";
import { entryDays, recordedEntry, sameEntry, type EntryState } from "./entries";
import { entryRevisionsTable, type EntryRevisionRow } from "./rows";

/*
 * Entry revision history. Called INSIDE the habit write transaction (the caller declares `habitEntryRevisions`):
 * for every day whose current entry changed it appends one revision row. A day that already had an entry but no
 * history yet (rows from before this table) first gets a synthesized revision 1 holding its previous state, so the
 * history always starts at the first state this device knew. A cleared day becomes a VOID revision that keeps the
 * previous kind / value, like the Backend's `correct` with `void: true`.
 */

export const revisionId = (habitId: string, day: string, rev: number) => `${habitId}|${day}|${rev}`;

export async function appendEntryRevisions(db: LocalDb, before: Habit, after: Habit, beforeAtIso: string, nowIso: string): Promise<void> {
  const table = entryRevisionsTable(db);
  const days = new Set([...entryDays(before), ...entryDays(after)]);
  for (const day of [...days].sort()) {
    const was = recordedEntry(before, day);
    const now = recordedEntry(after, day);
    if (sameEntry(was, now)) continue;
    const existing = await table.where("[habitId+localDate]").equals([after.id, day]).toArray();
    let rev = existing.reduce((max, row) => Math.max(max, row.rev), 0);
    const rows: EntryRevisionRow[] = [];
    const push = (state: EntryState) => {
      rev += 1;
      rows.push({ id: revisionId(after.id, day, rev), habitId: after.id, localDate: day, rev, kind: state.kind, state: state.state, value: state.value, recordedAt: nowIso });
    };
    if (rev === 0 && was) {
      push(was);
      rows[0]!.recordedAt = beforeAtIso;
    }
    if (now) push(now);
    else if (was) push({ ...was, state: "VOID" });
    if (rows.length) await table.bulkAdd(rows);
  }
}

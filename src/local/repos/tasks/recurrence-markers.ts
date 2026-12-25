import type { Task } from "@/data/domain";

/*
 * The identity rules of recurring tasks (see RECURRENCE_CONTRACT.md). Pure, importable by every lane.
 * - An OCCURRENCE task carries `recurrenceSeriesId` and `recurrenceOccurrenceId` (= the mapping row id).
 * - The MASTER task carries `recurrenceSeriesId` only. Online it is hidden from every list (the Backend
 *   excludes masters: tasks.repository.ts `masterRecurrence: { is: null }`, analytics, planning, reminders), so
 *   locally it is hidden too: the series definition lives on it, the user works on the occurrence tasks.
 */

/** `${seriesId}@${localDate}`: the key of an occurrence (mapping row id, `Task.recurrenceOccurrenceId`). */
export const occurrenceId = (seriesId: string, localDate: string) => `${seriesId}@${localDate}`;

export function parseOccurrenceId(id: string): { seriesId: string; localDate: string } | null {
  const at = id.lastIndexOf("@");
  return at > 0 ? { seriesId: id.slice(0, at), localDate: id.slice(at + 1) } : null;
}

type Marked = Pick<Task, "status" | "recurrenceSeriesId" | "recurrenceOccurrenceId">;

export const isRecurrenceOccurrenceTask = (task: Pick<Task, "recurrenceOccurrenceId">): boolean => !!task.recurrenceOccurrenceId;

/**
 * True for the (open) master of a series: not shown in lists, counts or statistics. A DONE master (only possible for
 * round-2 data, where any task could be completed while repeating) stays visible so a completed task is never hidden.
 */
export const isHiddenRecurrenceMaster = (task: Marked): boolean => !!task.recurrenceSeriesId && !task.recurrenceOccurrenceId && task.status === "open";

/** FNV/murmur-style 128-bit hash of `text` as 4 uint32 (sync: ids are needed inside a transaction). */
function hash128(text: string): number[] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/**
 * The STABLE id of the task of an occurrence: a name-based UUID (v5 layout) of the occurrence key. Every tab and
 * every device derives the same id for (seriesId, localDate), so a second materialisation can never produce a second
 * task (the `tasks` primary key rejects it) and sync can merge by id.
 */
export function occurrenceTaskId(seriesId: string, localDate: string): string {
  const hex = hash128(`planexa:task-occurrence:${occurrenceId(seriesId, localDate)}`)
    .map((part) => part.toString(16).padStart(8, "0"))
    .join("");
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

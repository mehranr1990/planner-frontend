import type { Table } from "dexie";
import type { Reminder, ReminderDelivery, ReminderInput, ReminderSchedule, RemindersRepository } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { msToInstant, parseClockTime, parseDay } from "@/lib/dates/clock-time";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import type { TaskRow } from "../shared/task-rows";
import { writeDomain } from "./atomic";
import { nextOccurrence, type ReminderTask } from "./reminder-schedule";
import { firesTable, remindersTable, tombstonesTable, type ReminderRow } from "./rows";

/*
 * Local Reminders: definitions + computed `nextAt`, linked to a task by id. The tasks table is only READ (never
 * written, never part of the write transaction). A reminder is shown only while the app is open (see
 * LIMITATIONS.md); email / web push cannot exist locally, so only the in-app channel is accepted.
 */

const MAX_TITLE = 300;
const MAX_BODY = 2000;
const MAX_OFFSET_MINUTES = 525_600;

function invalid(message: string): never {
  throw new RepositoryError("invalid", message);
}

function checkSchedule(schedule: ReminderSchedule, taskId: string | null): void {
  if (schedule.kind === "at") {
    if (Number.isNaN(Date.parse(schedule.at))) invalid("Bad reminder time");
    return;
  }
  if (schedule.kind === "local") {
    if (parseDay(schedule.day) === null || parseClockTime(schedule.time) === null) invalid("Bad reminder day or time");
    if (schedule.repeat && taskId) invalid("A task reminder cannot repeat");
    if (schedule.repeat) {
      const { interval, frequency, weekdays, count, until } = schedule.repeat;
      if (!Number.isInteger(interval) || interval < 1 || interval > 365) invalid("The interval is 1–365");
      if (frequency === "weekdays" && weekdays.length === 0) invalid("Pick at least one weekday");
      if (count !== null && (!Number.isInteger(count) || count < 1)) invalid("Bad repeat count");
      if (until !== null && parseDay(until) === null) invalid("Bad repeat end");
    }
    return;
  }
  if (taskId === null) invalid("A task reminder needs its task");
  if (!Number.isInteger(schedule.offsetMinutes) || Math.abs(schedule.offsetMinutes) > MAX_OFFSET_MINUTES) invalid("Bad reminder offset");
  if (schedule.field === "scheduled" && (!schedule.time || parseClockTime(schedule.time) === null)) invalid("A scheduled-day reminder needs a time");
}

function checkInput(input: Partial<ReminderInput>): void {
  if (input.title !== undefined && (!input.title.trim() || input.title.trim().length > MAX_TITLE)) invalid("A reminder needs a title (≤ 300)");
  if (input.body && input.body.length > MAX_BODY) invalid("Note is too long");
  if (input.channels !== undefined) {
    if (input.channels.length === 0 || new Set(input.channels).size !== input.channels.length) invalid("A reminder needs a title and a channel");
    // Honest locally: nothing can send email or push without a server.
    if (input.channels.some((channel) => channel !== "inApp")) invalid("Only in-app reminders work offline");
  }
}

/**
 * The one place a reminder row is validated, built and written. The repository's create and the capture lane's inbox
 * conversion (inside its own transaction, with `remindersTable` in its table list) both call it, so the rules cannot diverge.
 * `task` is the already-read linked task (null for a free reminder); reading it is the caller's job.
 */
export async function createReminderInTx(
  db: LocalDb,
  ctx: LocalRepoContext,
  input: ReminderInput,
  task: ReminderTask | null,
  emit: EmitOp,
): Promise<ReminderRow> {
  checkInput(input);
  if (!input.title.trim() || input.channels.length === 0) invalid("A reminder needs a title and a channel");
  checkSchedule(input.schedule, input.taskId);
  const clock = ctx.clock();
  const row: ReminderRow = {
    id: ctx.newId(),
    rev: 1,
    updatedAt: clock,
    armedAt: clock,
    title: input.title.trim(),
    body: input.body?.trim() || null,
    taskId: input.taskId,
    schedule: structuredClone(input.schedule),
    channels: [...input.channels],
    urgent: input.urgent,
    state: "active",
    nextAt: null,
  };
  row.nextAt = nextOccurrence({ schedule: row.schedule, task }, Date.parse(ctx.now()));
  await remindersTable(db).put(row);
  const { rev: _rev, updatedAt: _updatedAt, armedAt: _armedAt, ...payload } = row;
  emit({ entityType: "reminder", entityId: row.id, op: "create", payload });
  return row;
}

export function createLocalRemindersRepository(db: LocalDb, ctx: LocalRepoContext): RemindersRepository {
  const tasks = (): Table<TaskRow, string> => db.table("tasks");

  /** Read-only look at the linked task; a missing task is a refusal on write, a null on read. */
  async function taskOf(taskId: string | null): Promise<ReminderTask | null> {
    if (!taskId) return null;
    const row = await tasks().get(taskId);
    return row ? { date: row.date, time: row.time, deadline: row.deadline, status: row.status } : null;
  }

  async function requireTask(taskId: string | null): Promise<ReminderTask | null> {
    const task = await taskOf(taskId);
    if (taskId && !task) throw new RepositoryError("not-found", "No task");
    return task;
  }

  const nextAtOf = (row: Pick<ReminderRow, "schedule" | "state">, task: ReminderTask | null, nowMs: number) =>
    row.state === "paused" ? null : nextOccurrence({ schedule: row.schedule, task }, nowMs);

  /** The DTO with `nextAt` / `exhausted` computed for `now` (task-relative ones follow the task's current date). */
  function toReminder(row: ReminderRow, task: ReminderTask | null, nowMs: number): Reminder {
    const nextAt = nextAtOf(row, task, nowMs);
    return {
      id: row.id,
      revision: row.rev,
      title: row.title,
      body: row.body,
      taskId: row.taskId,
      schedule: structuredClone(row.schedule),
      channels: [...row.channels],
      urgent: row.urgent,
      state: row.state,
      nextAt,
      exhausted: row.state === "active" && nextAt === null && !(row.schedule.kind === "task" && task === null),
    };
  }

  const payloadOf = (row: ReminderRow) => {
    const { rev: _rev, updatedAt: _updatedAt, armedAt: _armedAt, ...rest } = row;
    return rest;
  };

  async function put(row: ReminderRow, before: ReminderRow | undefined, emit: EmitOp): Promise<void> {
    await remindersTable(db).put(row);
    emit(
      before
        ? { entityType: "reminder", entityId: row.id, op: "update", baseRev: before.rev, payload: payloadOf(row) }
        : { entityType: "reminder", entityId: row.id, op: "create", payload: payloadOf(row) },
    );
  }

  async function current(reminder: Reminder): Promise<ReminderRow> {
    const row = await remindersTable(db).get(reminder.id);
    if (!row) throw new RepositoryError("not-found", "No reminder");
    if (row.rev !== reminder.revision) throw new RepositoryError("conflict", "Changed elsewhere");
    return row;
  }

  return {
    moveTask: true,
    async list(filter = {}) {
      const nowMs = Date.parse(ctx.now());
      const rows = (await remindersTable(db).toArray())
        .filter((row) => !filter.taskId || row.taskId === filter.taskId)
        .sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
      const out: Reminder[] = [];
      for (const row of rows) out.push(toReminder(row, await taskOf(row.taskId), nowMs));
      return out;
    },
    async create(input) {
      // Validate before reading the task so a bad input never touches storage; the same checks run again in the helper.
      checkInput(input);
      checkSchedule(input.schedule, input.taskId);
      const task = await requireTask(input.taskId);
      return writeDomain(db, [remindersTable(db)], async (_tx, emit) => {
        const row = await createReminderInTx(db, ctx, input, task, emit);
        return toReminder(row, task, Date.parse(ctx.now()));
      });
    },
    async update(reminder, patch) {
      checkInput(patch);
      const taskId = patch.taskId !== undefined ? patch.taskId : reminder.taskId;
      const schedule = patch.schedule ?? reminder.schedule;
      checkSchedule(schedule, taskId);
      // Only a new link must exist: a reminder whose task was deleted can still be edited, or moved away.
      const task = taskId === reminder.taskId ? await taskOf(taskId) : await requireTask(taskId);
      return writeDomain(db, [remindersTable(db)], async (_tx, emit) => {
        const before = await current(reminder);
        const scheduleChanged = patch.schedule !== undefined || patch.taskId !== undefined;
        const clock = ctx.clock();
        const row: ReminderRow = {
          ...before,
          rev: before.rev + 1,
          updatedAt: clock,
          // A new time re-arms the reminder: an old instant of the new schedule must not fire at once.
          armedAt: scheduleChanged ? clock : before.armedAt,
          title: patch.title !== undefined ? patch.title.trim() : before.title,
          body: patch.body !== undefined ? patch.body?.trim() || null : before.body,
          taskId,
          schedule: patch.schedule ? structuredClone(patch.schedule) : before.schedule,
          channels: patch.channels ? [...patch.channels] : before.channels,
          urgent: patch.urgent ?? before.urgent,
        };
        row.nextAt = nextAtOf(row, task, Date.parse(ctx.now()));
        await put(row, before, emit);
        return toReminder(row, task, Date.parse(ctx.now()));
      });
    },
    async setPaused(reminder, paused) {
      return writeDomain(db, [remindersTable(db)], async (_tx, emit) => {
        const before = await current(reminder);
        const clock = ctx.clock();
        const row: ReminderRow = {
          ...before,
          rev: before.rev + 1,
          updatedAt: clock,
          state: paused ? "paused" : "active",
          // Resuming does not replay what passed while paused.
          armedAt: paused ? before.armedAt : clock,
        };
        const task = await taskOf(row.taskId);
        row.nextAt = nextAtOf(row, task, Date.parse(ctx.now()));
        await put(row, before, emit);
        return toReminder(row, task, Date.parse(ctx.now()));
      });
    },
    async remove(reminder) {
      await writeDomain(db, [remindersTable(db), tombstonesTable(db), firesTable(db)], async (_tx, emit) => {
        const before = await current(reminder);
        const clock = ctx.clock();
        await remindersTable(db).delete(before.id);
        await firesTable(db).where("entityId").equals(before.id).delete();
        await tombstonesTable(db).put({ id: before.id, entityType: "reminder", deletedAt: clock, updatedAt: clock, rev: before.rev });
        emit({ entityType: "reminder", entityId: before.id, op: "delete", baseRev: before.rev, payload: { id: before.id } });
      });
    },
    async deliveries(reminderId): Promise<ReminderDelivery[]> {
      // Real local records only: when the in-app check showed it. No email / push ever existed here.
      if (!(await remindersTable(db).get(reminderId))) throw new RepositoryError("not-found", "No reminder");
      const fires = (await firesTable(db).where("entityId").equals(reminderId).toArray()).sort((a, b) => b.shownAt - a.shownAt);
      return fires.map((fire) => ({
        id: fire.id,
        channel: "inApp" as const,
        state: "delivered" as const,
        at: msToInstant(fire.shownAt),
        attempts: 1,
        reason: null,
      }));
    },
  };
}

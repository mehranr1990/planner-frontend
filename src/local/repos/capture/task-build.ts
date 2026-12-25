import { RepositoryError, type NewTaskInput } from "@/data/repositories";
import type { Task } from "@/data/domain";
import { MINUTES_PER_DAY, parseClockTime, parseDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import type { LocalRepoContext } from "../shared/context";
import { putTaskCreate, tasksTable, type TaskRow } from "../shared/task-rows";
import type { EmitOp } from "../../db";

/*
 * The task a conversion creates. Same defaults as the Tasks repository's `create` (personal scope, open, order after
 * the last ordered task, createdAt = now, "created" activity line), so a converted task is indistinguishable from one
 * made in the Tasks screen.
 */
export type ConversionTaskInput = Pick<
  NewTaskInput,
  "title" | "date" | "time" | "durationMinutes" | "priority" | "energy" | "context" | "scope" | "area" | "project" | "labels" | "recurring" | "deadline" | "goalId"
>;

/** Validation that needs no stored state: run it BEFORE the transaction so a bad input never opens one. */
export function validateConversionTask(input: ConversionTaskInput): void {
  if (input.scope && input.scope !== "personal") throw new LocalUnavailableError("projects");
  // A project name would store a dangling reference to a Project that does not exist locally (P16).
  if (input.project) throw new LocalUnavailableError("projects");
  if (input.goalId) throw new LocalUnavailableError("goals");
  if (input.title.trim() === "") throw new RepositoryError("invalid", "A task needs a title");
  for (const day of [input.date, input.deadline]) {
    if (day && !parseDay(day)) throw new RepositoryError("invalid", `Not a day: "${day}"`);
  }
  if (input.time) {
    const minutes = parseClockTime(input.time);
    if (minutes === null || minutes >= MINUTES_PER_DAY) throw new RepositoryError("invalid", `Not a time: "${input.time}"`);
    if (!input.date) throw new RepositoryError("invalid", "A time needs a date");
  }
  const duration = input.durationMinutes;
  if (duration !== undefined && duration !== null && (!Number.isFinite(duration) || duration <= 0)) {
    throw new RepositoryError("invalid", `Not a duration: ${duration}`);
  }
}

/** Inside the transaction: creates the task (rev 1, one create op) and returns it. */
export async function createConvertedTask(
  db: LocalDb,
  ctx: LocalRepoContext,
  emit: EmitOp,
  input: ConversionTaskInput,
  source: "inbox-voice" | "inbox" | "manual",
  extra: Partial<Pick<Task, "description">> = {},
): Promise<TaskRow> {
  const orders = (await tasksTable(db).toArray()).flatMap((row) => (row.order === undefined ? [] : [row.order]));
  const id = ctx.newId();
  const instant = ctx.now();
  const task: Task = {
    id,
    title: input.title.trim(),
    scope: "personal",
    priority: input.priority ?? null,
    energy: input.energy ?? null,
    context: input.context ?? null,
    durationMinutes: input.durationMinutes ?? null,
    date: input.date ?? null,
    time: input.time ?? null,
    status: "open",
    order: orders.length > 0 ? Math.max(...orders) + 1 : 0,
    createdAt: instant,
  };
  if (input.area) task.area = { id: input.area.id, name: input.area.name };
  if (input.deadline) task.deadline = input.deadline;
  if (input.labels?.length) task.labels = [...input.labels];
  if (input.recurring) task.recurring = true;
  if (extra.description) task.description = extra.description;
  task.activity = [{ id: `a-${id}-created`, at: instant, kind: "created", source }];
  return putTaskCreate(db, task, ctx.clock(), emit);
}

/** A task a conversion points at must exist and be Personal (Project tasks are P16). */
export async function requirePersonalTask(db: LocalDb, taskId: string): Promise<TaskRow> {
  const row = await tasksTable(db).get(taskId);
  if (!row) throw new RepositoryError("not-found", `No task "${taskId}"`);
  if (row.scope !== "personal") throw new LocalUnavailableError("projects");
  return row;
}

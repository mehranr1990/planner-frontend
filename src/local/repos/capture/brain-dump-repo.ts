import type { BrainDumpLine, BrainDumpPage, BrainDumpPageSummary, Task } from "@/data/domain";
import { RepositoryError, type BrainDumpRepository, type BrainDumpSnapshot } from "@/data/repositories";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { dropInboxIfAny, insertInbox } from "./inbox-store";
import { atomic, brainDumpTable, checkDay, inboxTable, toPage, type BrainDumpRow } from "./rows";
import { createConvertedTask, requirePersonalTask, validateConversionTask, type ConversionTaskInput } from "./task-build";

/*
 * Local Brain Dump (P08): one stored page per day (its lines in order), one outbox op per changed page, plus one per
 * Inbox item a "send to Inbox" creates or an Undo drops, all in the same transaction. Rules mirror mock-brain-dump.ts.
 * Sorting to note / journal / event only tags the line (as in Mock and live mode: the UI does the later step itself);
 * sorting to a task needs a Personal task that exists.
 */

const SORT_FIELDS = ["sortedTo", "sortedDay", "taskId", "inboxItemId", "struck"] as const;

const isBlank = (line: BrainDumpLine) => line.text.trim() === "";
const isUnsorted = (line: BrainDumpLine) => !isBlank(line) && !line.sortedTo && !line.struck;

function clearSort(line: BrainDumpLine): void {
  for (const field of SORT_FIELDS) delete line[field];
}

function linesOrThrow(page: BrainDumpRow, ids: readonly string[]): BrainDumpLine[] {
  return ids.map((id) => {
    const line = page.lines.find((item) => item.id === id);
    if (!line) throw new RepositoryError("not-found", `No line "${id}" on ${page.day}`);
    return line;
  });
}

function trimTrailing(page: BrainDumpRow): void {
  while (page.lines.length > 0 && isBlank(page.lines[page.lines.length - 1]!)) page.lines.pop();
}

function take(page: BrainDumpRow, ids: ReadonlySet<string>, inboxItemIds: string[] = []): BrainDumpSnapshot {
  const snapshot: BrainDumpSnapshot = { day: page.day, lines: [], positions: [], inboxItemIds };
  page.lines.forEach((line, index) => {
    if (!ids.has(line.id)) return;
    snapshot.lines.push(structuredClone(line));
    snapshot.positions.push(index);
  });
  page.lines = page.lines.filter((line) => !ids.has(line.id));
  return snapshot;
}

const pageOf = (stored: BrainDumpRow | undefined, day: string): BrainDumpRow => (stored ? structuredClone(stored) : { day, lines: [], savedAt: null, rev: 0, updatedAt: 0 });

/** Stores `page` over `stored` (rev + 1, one create or update op for the page). */
async function storePage(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, stored: BrainDumpRow | undefined, page: BrainDumpRow): Promise<BrainDumpRow> {
  const row: BrainDumpRow = { ...page, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.clock() };
  await brainDumpTable(db).put(row);
  emit(
    stored
      ? { entityType: "brainDumpPage", entityId: page.day, op: "update", baseRev: stored.rev, payload: toPage(row) }
      : { entityType: "brainDumpPage", entityId: page.day, op: "create", payload: toPage(row) },
  );
  return row;
}

/** Inside a caller's transaction (it must declare the brain dump table): appends a line to the day's page (Inbox -> Brain Dump). */
export async function appendBrainDumpLineInTx(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, day: string, text: string): Promise<BrainDumpLine> {
  checkDay(day);
  if (text.trim() === "") throw new RepositoryError("invalid", "A thought needs text");
  const stored = await brainDumpTable(db).get(day);
  const page = pageOf(stored, day);
  trimTrailing(page);
  const line: BrainDumpLine = { id: ctx.newId(), text: text.trim() };
  page.lines.push(line);
  page.savedAt = ctx.now();
  await storePage(db, ctx, emit, stored, page);
  return structuredClone(line);
}

export function createLocalBrainDumpRepository(db: LocalDb, ctx: LocalRepoContext): BrainDumpRepository {
  const tables = () => [brainDumpTable(db), inboxTable(db), tasksTable(db)];

  /** Reads the day's page inside the writing transaction, lets `work` change a copy, stores it (create or update op). */
  async function edit<R>(day: string, work: (page: BrainDumpRow, emit: EmitOp) => Promise<R> | R): Promise<R> {
    checkDay(day);
    return atomic(db, tables(), async (emit) => {
      const stored = await brainDumpTable(db).get(day);
      const page = pageOf(stored, day);
      const result = await work(page, emit);
      await storePage(db, ctx, emit, stored, page);
      return result;
    });
  }

  async function send(page: BrainDumpRow, lines: readonly BrainDumpLine[], emit: EmitOp): Promise<string[]> {
    const created: string[] = [];
    for (const line of lines) {
      if (isBlank(line)) continue;
      const item = await insertInbox(db, ctx, emit, line.text, "brain-dump");
      clearSort(line);
      line.sortedTo = "inbox";
      line.inboxItemId = item.id;
      created.push(item.id);
    }
    page.savedAt = ctx.now();
    return created;
  }

  const stamp = (page: BrainDumpRow) => void (page.savedAt = ctx.now());

  return {
    async pages() {
      const today = ctx.today();
      const summaries: BrainDumpPageSummary[] = (await brainDumpTable(db).toArray())
        .filter((page) => page.day === today || page.lines.some((line) => !isBlank(line)))
        .map((page) => ({
          day: page.day,
          lineCount: page.lines.filter((line) => !isBlank(line)).length,
          unsortedCount: page.lines.filter(isUnsorted).length,
        }));
      if (!summaries.some((page) => page.day === today)) summaries.push({ day: today, lineCount: 0, unsortedCount: 0 });
      return summaries.sort((a, b) => b.day.localeCompare(a.day));
    },

    async page(day) {
      checkDay(day);
      const row = await brainDumpTable(db).get(day);
      return row ? toPage(row) : { day, lines: [], savedAt: null };
    },

    async save(day, input) {
      const ids = new Set<string>();
      for (const line of input) {
        if (!line.id || ids.has(line.id)) throw new RepositoryError("invalid", `Line ids must be unique and set ("${line.id}")`);
        ids.add(line.id);
      }
      return edit(day, (page) => {
        const known = new Map(page.lines.map((line) => [line.id, line]));
        page.lines = input.map(({ id, text }) => ({ ...(known.get(id) ?? {}), id, text }));
        trimTrailing(page);
        stamp(page);
        return toPage(page);
      });
    },

    async add(day, text) {
      if (text.trim() === "") throw new RepositoryError("invalid", "A thought needs text");
      return edit(day, (page) => {
        trimTrailing(page);
        const line: BrainDumpLine = { id: ctx.newId(), text: text.trim() };
        page.lines.push(line);
        stamp(page);
        return structuredClone(line);
      });
    },

    async sort(day, ids, { to, day: target, taskId }) {
      checkDay(day);
      if (target != null) checkDay(target);
      if (to === "task" && !taskId) throw new RepositoryError("invalid", "A task destination needs the created task");
      return edit(day, async (page, emit) => {
        const lines = linesOrThrow(page, ids);
        if (to === "inbox") {
          await send(page, lines, emit);
          return toPage(page);
        }
        if (taskId) await requirePersonalTask(db, taskId);
        for (const line of lines) {
          clearSort(line);
          line.sortedTo = to;
          if (target) line.sortedDay = target;
          if (taskId && to === "task") line.taskId = taskId;
        }
        stamp(page);
        return toPage(page);
      });
    },

    async strike(day, ids, struck) {
      return edit(day, (page) => {
        for (const line of linesOrThrow(page, ids)) {
          clearSort(line);
          if (struck) line.struck = true;
        }
        stamp(page);
        return toPage(page);
      });
    },

    async unsort(day, ids) {
      return edit(day, async (page, emit) => {
        for (const line of linesOrThrow(page, ids)) {
          if (line.inboxItemId) await dropInboxIfAny(db, ctx, emit, line.inboxItemId);
          clearSort(line);
        }
        stamp(page);
        return toPage(page);
      });
    },

    async sendToInbox(day, ids) {
      return edit(day, async (page, emit) => {
        await send(page, linesOrThrow(page, ids), emit);
        return toPage(page);
      });
    },

    async remove(day, ids) {
      return edit(day, (page) => {
        linesOrThrow(page, ids);
        const restore = take(page, new Set(ids));
        stamp(page);
        return { page: toPage(page), restore };
      });
    },

    async clear(day, unsorted) {
      return edit(day, async (page, emit) => {
        const rest = page.lines.filter(isUnsorted);
        const created = unsorted === "inbox" ? await send(page, rest, emit) : [];
        // "keep" leaves the unsorted lines (closed up: the blank lines between go too).
        const leaving = page.lines.filter((line) => unsorted !== "keep" || !isUnsorted(line));
        const restore = take(page, new Set(leaving.map((line) => line.id)), created);
        stamp(page);
        return { page: toPage(page), restore };
      });
    },

    async restore(snapshot) {
      return edit(snapshot.day, async (page, emit) => {
        for (const id of snapshot.inboxItemIds) await dropInboxIfAny(db, ctx, emit, id);
        const dropped = new Set(snapshot.inboxItemIds);
        snapshot.lines.forEach((line, index) => {
          if (page.lines.some((item) => item.id === line.id)) return;
          const back = structuredClone(line);
          if (back.inboxItemId && dropped.has(back.inboxItemId)) clearSort(back);
          page.lines.splice(Math.min(snapshot.positions[index] ?? page.lines.length, page.lines.length), 0, back);
        });
        stamp(page);
        return toPage(page);
      });
    },
  };
}

/**
 * Brain Dump "Convert to task" as ONE transaction: the new task (create op) and the line's task tag (page update op).
 * The Brain Dump screen still does create-then-sort as two calls (seam gap, reported to the coordinator); a screen
 * wired to this function cannot leave a task without its tag, or a tag without its task.
 */
export async function convertBrainDumpLineToTask(
  db: LocalDb,
  ctx: LocalRepoContext,
  args: { day: string; lineId: string; task: ConversionTaskInput },
): Promise<{ task: Task; page: BrainDumpPage }> {
  checkDay(args.day);
  validateConversionTask(args.task);
  return atomic(db, [brainDumpTable(db), tasksTable(db)], async (emit) => {
    const stored = await brainDumpTable(db).get(args.day);
    if (!stored) throw new RepositoryError("not-found", `No line "${args.lineId}" on ${args.day}`);
    const page = structuredClone(stored);
    const line = linesOrThrow(page, [args.lineId])[0]!;
    const row = await createConvertedTask(db, ctx, emit, args.task, "manual");
    clearSort(line);
    line.sortedTo = "task";
    line.taskId = row.id;
    if (row.date) line.sortedDay = row.date;
    page.savedAt = ctx.now();
    const next: BrainDumpRow = { ...page, rev: stored.rev + 1, updatedAt: ctx.clock() };
    await brainDumpTable(db).put(next);
    emit({ entityType: "brainDumpPage", entityId: args.day, op: "update", baseRev: stored.rev, payload: toPage(next) });
    const { rev: _rev, updatedAt: _updatedAt, done: _done, ...task } = structuredClone(row);
    return { task, page: toPage(next) };
  });
}

/*
 * SYNC COVERAGE REGISTRY: every table of MIGRATIONS and every stored field, with what happens to it under Sync.
 * coverage.test.ts fails on anything missing here, and on any gap that is not named in its KNOWN_GAPS list.
 *
 * The field maps are `Record<KeysOf<Row>, Entry>`: a new field of a row type fails `tsc` until it is classified.
 * Classify honestly:
 *   sync(type)     carried by that server type (both ways unless a gap is attached);
 *   device(why)    truly meaningless on another device (bookkeeping of this database, this screen, this link);
 *   derived(why)   rebuilt on the other device from synced data;
 *   unused(why)    declared, but no local code stores it;
 *   gap(id)        the person's data that is NOT carried today. The goal is that no gap is left.
 */
import type { PlannerSettings } from "@/features/planner-settings/planner-settings";
import type { Preferences } from "@/features/preferences/preferences-store";
import type { DraftRecord, MetaRecord, OutboxRecord, SchemaLogRecord, TombstoneRecord } from "../db";
import type { LocalFileBlobRow, LocalFileFolderRow, LocalFileRow, LocalFileVersion, LocalTaskFileLinkRow, LocalVoiceCaptureRow } from "../files/types";
import type { BrainDumpRow, GoalHabitLinkRow, GoalLogRow, GoalMetricRow, GoalMilestoneRow, GoalRow, GoalTaskLinkMeta, InboxRow, LifeAreaRow } from "../repos/capture/rows";
import type {
  AccountRow, BillPaymentRow, BillRow, BillVersionRow, BudgetDefRow, BudgetPeriodRow, BudgetRow, CategoryRow, LedgerRow,
  PostingRow, SavingsRow, SavingsVersionRow, TransactionRow, TxHistoryRow,
} from "../repos/finance/rows";
import type { TimeEntryRow, FocusDayRow } from "../repos/focus/rows";
import type { EntryRevisionRow, HabitRow, ReminderRow, RoutineDayRow, RoutineRow } from "../repos/habits/rows";
import type { ReviewRow } from "../repos/insights/review-repo";
import type { FolderDto, FolderRow, JournalRecordRow, JournalRevisionRow, JournalRow, NoteDto, NoteRevisionRow, NoteRow } from "../repos/notes/rows";
import type { PlanDayRow, PlanItemRow, PlanWeekRow } from "../repos/plan/planning-gap";
import type { BlockRow, CalendarExtras, OccurrenceException, PriorityRow, WorkingHoursRow } from "../repos/plan/rows";
import type { ProjectFieldRow, ProjectRow, ProjectWorkflowDraftRow, ProjectWorkflowRow } from "../repos/projects/core/rows";
import type { DocumentRow, DocumentVersionRow } from "../repos/projects/documents/rows";
import type {
  ActivityRow, AllocationRow, CapacityRow, GoalRow as ProjectGoalRow, MemberAssignmentRow, MilestoneRow, PhaseRow, RiskCommentRow, RiskHistoryRow, RiskRow,
} from "../repos/projects/extras/rows";
import type {
  ProjectTaskChecklistRow, ProjectTaskCommentRow, ProjectTaskDepRow, ProjectTaskDetailRow, ProjectTaskFieldValueRow,
  ProjectTaskRow, ProjectTaskTombstone, ProjectTaskWorkLogRow,
} from "../repos/projects/tasks/rows";
import type { NotificationPrefsRow } from "../repos/settings/rows";
import type { ProjectionMarks } from "../repos/projects/tasks/projection";
import type { TaskRow } from "../repos/shared/task-rows";
import type { LabelRow } from "../repos/tasks/labels-repo";
import type { OccurrenceRow, RecurrenceRow } from "../repos/tasks/recurrence-repo";

export type Domain = "tasks" | "calendar" | "capture" | "goals" | "habits" | "writing" | "finance" | "focus" | "settings" | "files" | "projects";

/**
 * Where the missing piece is.
 *  client  = Sync already has the type and command; only the client is missing.
 *  wire    = the server stores it (or REST can do it), the sync contract does not carry it.
 *  server  = no column / no command anywhere: the Backend needs a migration or a new rule.
 */
export type Missing = "client" | "wire" | "server";

const gapList = <const T extends Record<string, readonly [Domain, Missing, string]>>(value: T) => value;

export const GAPS = gapList({
  "task-order": ["tasks", "server", "Manual order of tasks"],
  "task-notes": ["tasks", "server", "Task notes"],
  "task-activity": ["tasks", "server", "Task activity history"],
  "task-links": ["tasks", "server", "Task links (URLs, files, dependencies)"],
  "task-area": ["tasks", "server", "Task area / project name"],
  "task-stamps": ["tasks", "server", "Creation / completion instants are re-stamped by the server"],
  "task-goal-link": ["goals", "server", "Goal link of a repeating task or a Project task"],
  "task-project-copy": ["projects", "wire", "Energy, context, category, labels and checklist of the Personal copy of a Project task"],
  "recurrence-master-edit": ["tasks", "server", "Edits of a series master task are refused"],
  "block-energy": ["calendar", "server", "Energy of a time block"],
  "block-done": ["calendar", "server", "Done mark of a block without a task"],
  "block-routine-break": ["calendar", "server", "Routine and break blocks"],
  "project-task-planning": ["calendar", "wire", "Blocks, day plan, priorities, notes and reminders naming a Project task"],
  "calendar-recurrence-edit": ["calendar", "server", "Past occurrences and changes of a repeat rule the server refuses"],
  "capture-triage": ["capture", "wire", "Sorting a capture (no sync command; REST has /capture/:id/triage)"],
  "capture-details": ["capture", "server", "Capture time and recording length"],
  "goal-history": ["goals", "wire", "Progress snapshots made here and target-text history"],
  "goal-order": ["goals", "server", "Order of goals and metrics"],
  "goal-metric-primary": ["goals", "server", "Primary metric of a weighted goal"],
  "goal-next-action": ["goals", "server", "Next action of a milestone"],
  "goal-stamps": ["goals", "server", "Completion day of goals and milestones is re-stamped"],
  "habit-pinned": ["habits", "server", "Pinned habit"],
  "habit-order": ["habits", "server", "Order of habits and routines"],
  "habit-unit": ["habits", "server", "Unit spelling; type/unit change; later start day"],
  "habit-history": ["habits", "wire", "Revision history of habit entries"],
  "routine-times": ["habits", "server", "Routine run and creation times"],
  "writing-history": ["writing", "wire", "Note and journal revision history"],
  "writing-stamps": ["writing", "server", "Creation / check-in instants are re-stamped"],
  "journal-record-zone": ["writing", "client", "Time zone of a freeform journal record (upload sends the current zone)"],
  "finance-capture-source": ["finance", "client", "Source capture of an expense (FINANCE_TX_FROM_CAPTURE is not used)"],
  "finance-savings-history": ["finance", "wire", "Earlier versions of a savings goal"],
  "finance-stamps": ["finance", "server", "Creation instants are re-stamped"],
  "finance-bill-backdate": ["finance", "server", "Bill changes dated before today are refused"],
  "focus-count-only": ["focus", "server", "Count-only focus sessions and cycle number"],
  "focus-task-link": ["focus", "server", "Task link of time on a closed or repeating task"],
  "settings-account": ["settings", "client", "Language, calendar, time zone (SETTINGS exists)"],
  "settings-focus": ["settings", "client", "Focus timer settings (FOCUS_SETTINGS exists)"],
  "settings-app": ["settings", "server", "Digits, currency, modules, week, work hours, planning, review, privacy, insights"],
  "file-versions": ["files", "client", "Files with more than one version (FILE_VERSION_ADD exists)"],
  "file-version-notes": ["files", "server", "Version notes and restore marks"],
  "file-project-link": ["files", "wire", "Library file attached to a Project task; detaching a Project task file"],
  "file-stamps": ["files", "server", "File and folder creation instants"],
  "project-workflow": ["projects", "client", "Board / workflow and drafts (PROJECT_WORKFLOW_* exists)"],
  "project-workflow-extras": ["projects", "server", "Status categories, WIP limits, transition roles"],
  "project-settings": ["projects", "server", "Health, initials, template, weekly hours"],
  "project-delete-restore": ["projects", "wire", "Deleting and restoring a Project"],
  "project-task-milestone": ["projects", "wire", "Changing the milestone of an existing task"],
  "project-task-restore": ["projects", "server", "Restoring a deleted Project task"],
  "project-task-extras": ["projects", "server", "Calendar visibility, start instant; own time / duration / cleared day on the Personal copy"],
  "project-task-subtasks": ["projects", "client", "Subtasks of a Project task (the task commands take parentTaskId)"],
  // ── no field of their own (BEHAVIOUR_GAPS) ──
  "file-target": ["files", "client", "Files of a project goal, document or register item are not shown"],
  "saved-filters": ["tasks", "wire", "Saved task filters (server has them; no sync type, no local store)"],
  "comment-targets": ["projects", "client", "Comments on a project, goal or document are not shown"],
  "cancelled-column": ["projects", "client", "A cancelled task on a board without a cancelled column"],
  "milestone-other-phase": ["projects", "server", "A task in one phase with a milestone of another"],
  "routine-time-zone": ["habits", "server", "A routine in a time zone other than the account's"],
  "reminder-deleted-task": ["habits", "server", "A reminder whose task was deleted before the first upload"],
  "planning-review-daily": ["calendar", "client", "Morning and evening reviews made online are not shown"],
  "project-order": ["projects", "server", "Order of custom fields"],
  "project-field-extras": ["projects", "server", "URL type, required flag, applies-to of custom fields"],
  "project-dependency-type": ["projects", "server", "Changing a dependency type; milestone dependencies"],
  "project-risk-extras": ["projects", "server", "Risk trigger, review date, links, watching status, checklist details"],
  "project-risk-history": ["projects", "client", "Risk history (PROJECT_RISK_HISTORY exists, pull only)"],
  "project-activity": ["projects", "wire", "Project activity log"],
  "project-allocation": ["projects", "wire", "Allocations (PROJECT_ALLOCATION_SET needs a TaskAssignment type)"],
  "project-goal-delete": ["projects", "server", "Deleting a project goal"],
  "project-comment-history": ["projects", "wire", "Edit history of comments"],
  "project-document-versions": ["projects", "server", "Document saves between two syncs"],
  "project-stamps": ["projects", "server", "Creation / change instants of project records"],
});

export type GapId = keyof typeof GAPS;

export type Entry =
  | { status: "synced"; type: string; gaps: readonly GapId[] }
  | { status: "device" | "derived" | "unused"; why: string }
  | { status: "gap"; gaps: readonly GapId[] };

/** Carried by `type`; `gaps` names the cases in which it is not. */
const sync = (type: string, ...gaps: GapId[]): Entry => ({ status: "synced", type, gaps });
const device = (why: string): Entry => ({ status: "device", why });
const derived = (why: string): Entry => ({ status: "derived", why });
const unused = (why: string): Entry => ({ status: "unused", why });
const gap = (...gaps: GapId[]): Entry => ({ status: "gap", gaps });

/** Every key of every member of a union. */
export type KeysOf<T> = T extends unknown ? keyof T & string : never;
export type FieldMap = Readonly<Record<string, Entry>>;

export interface TableCoverage {
  fields: FieldMap;
  /** Whole rows (a variant of the table) that are not carried. */
  rowGaps: readonly GapId[];
  /** Set: the whole table stays on this device, whatever fields it gets. */
  device?: string;
}

const fields =
  <Row>() =>
  (map: Record<KeysOf<Row>, Entry>): FieldMap =>
    map;
const table = (map: FieldMap, ...rowGaps: GapId[]): TableCoverage => ({ fields: map, rowGaps });
const local = (why: string): TableCoverage => ({ fields: {}, rowGaps: [], device: why });

const rev = device("local revision of this database");
const updatedAt = device("local write time of this database");
const key = derived("id of the record; the other device maps it");
const projectId = derived("the Project the record arrives in");

// ── fields the adapters or other modules add beside the declared row types ────────────────────────────────────────

/** adapters/finance.ts BillExtras. */
type BillExtras = { accountId?: string; timezone?: string };
/** adapters/finance.ts: the server transaction that settled a paid mark. */
type PaymentExtras = { transactionId?: string };
/** adapters/finance.ts LedgerEntry: chain marks of a ledger row reversed online. */
type LedgerChain = Partial<Pick<TxHistoryRow, "effect" | "state" | "originalId" | "replacesId" | "reversalId" | "replacementId" | "restoredFromId">>;
/** adapters/projects.ts: the server colour kept beside the tint. */
type ProjectExtras = { syncColor?: unknown };
/** adapters/goals.ts LinkMeta. */
type LinkExtras = { shared?: boolean };
/** repos/projects/core/hold.ts. */
type HeldExtras = { heldProjectId?: string };

export const TABLE_COVERAGE: Readonly<Record<string, TableCoverage>> = {
  // ── core ────────────────────────────────────────────────────────────────────────────────────────────────────
  meta: {
    ...table(fields<MetaRecord>()({ key: device("per-device key"), value: device("sync file journal and per-device state") })),
    device: "per-device keys (upload journal of sync)",
  },
  outbox: {
    ...table(
      fields<OutboxRecord & HeldExtras>()({
        seq: device("queue position"), opId: device("queue identity"), entityType: device("queue"), entityId: device("queue"), op: device("queue"),
        baseRev: device("queue"), payload: device("queue; the rows themselves are synced"), status: device("queue"), createdAt: device("queue"),
        attempts: device("queue"), heldProjectId: device("hold mark of this device"),
      }),
    ),
    device: "unsent-work queue of this database",
  },
  drafts: { ...table(fields<DraftRecord>()({ key: device("form draft"), value: device("form draft"), updatedAt })), device: "half-typed forms of this device's open tabs" },
  schemaLog: { ...table(fields<SchemaLogRecord>()({ id: device("log"), version: device("log"), at: device("log") })), device: "migration log of this database" },

  // ── tasks ───────────────────────────────────────────────────────────────────────────────────────────────────
  tasks: table(
    fields<TaskRow & ProjectionMarks>()({
      projectId: derived("set on the Personal copy of a Project task"),
      projectTaskId: derived("set on the Personal copy of a Project task"),
      id: sync("TASK"),
      parentTaskId: sync("TASK"),
      title: sync("TASK"),
      scope: derived("personal, or the Project the task arrives in"),
      area: gap("task-area"),
      project: gap("task-area"),
      priority: sync("TASK"),
      energy: sync("TASK", "task-project-copy"),
      context: sync("TASK", "task-project-copy"),
      durationMinutes: sync("TASK", "project-task-extras"),
      date: sync("TASK", "project-task-extras"),
      time: sync("TASK", "project-task-extras"),
      deadline: sync("TASK"),
      status: sync("TASK"),
      completedAt: gap("task-stamps"),
      movedCount: unused("no local repository writes it"),
      spentMinutes: unused("no local repository writes it"),
      subtasks: derived("counted from the checklist"),
      labels: sync("TASK", "task-project-copy"),
      labelDetails: derived("copied from the LABEL rows"),
      recurring: derived("set from the series"),
      recurrenceSeriesId: sync("RECURRENCE"),
      recurrenceOccurrenceId: sync("TASK_OCCURRENCE"),
      goalId: sync("GOAL", "task-goal-link"),
      goalTitle: derived("title of the linked goal"),
      order: gap("task-order"),
      createdAt: gap("task-stamps"),
      description: sync("TASK"),
      checklist: sync("CHECKLIST", "task-project-copy"),
      notes: gap("task-notes"),
      activity: gap("task-activity"),
      links: gap("task-links"),
      category: sync("TASK", "task-project-copy"),
      rev,
      updatedAt,
      done: derived("index of status"),
    }),
    "recurrence-master-edit",
  ),
  tombstones: table(
    fields<TombstoneRecord & { deletedAt?: number; extras?: unknown }>()({
      id: sync("*_DELETE"),
      entityType: device("deletion mark; the deletion itself is sent"),
      rev,
      updatedAt,
      deletedAt: device("local undo window"),
      extras: device("what Undo restores on this device"),
    }),
  ),
  taskRecurrences: table(
    fields<RecurrenceRow>()({
      id: key,
      taskId: sync("RECURRENCE"),
      rule: sync("RECURRENCE"),
      exceptions: derived("legacy form; occurrences carry the decisions"),
      rev,
      updatedAt,
      createdAt: derived("server creation time, bookkeeping only"),
      retiredAt: sync("RECURRENCE"),
      retiredReason: derived("canceled, or the task was deleted"),
      scannedThrough: device("materialisation progress of this device"),
      legacyConvertedAt: device("one-time conversion mark"),
    }),
  ),
  taskRecurrenceOccurrences: table(
    fields<OccurrenceRow>()({
      id: key,
      seriesId: sync("TASK_OCCURRENCE"),
      localDate: sync("TASK_OCCURRENCE"),
      localTime: derived("from the series, sent back by the server"),
      timezone: derived("from the series, sent back by the server"),
      taskId: sync("TASK_OCCURRENCE"),
      scheduledAt: derived("from date, time and zone"),
      state: sync("TASK_OCCURRENCE"),
      reason: sync("TASK_OCCURRENCE"),
      exception: derived("set by the server"),
      rev,
      updatedAt,
      createdAt: derived("bookkeeping"),
    }),
  ),
  taskLabels: table(
    fields<LabelRow>()({
      id: sync("LABEL"), name: sync("LABEL"), color: sync("LABEL"), archivedAt: sync("LABEL"),
      createdAt: derived("server creation time, never shown"), revision: rev, updatedAt, rev,
    }),
  ),
  taskLabelTombstones: table(
    fields<{ id: string; entityType: string; deletedAt: number; updatedAt: number; rev: number }>()({
      id: sync("LABEL"), entityType: device("deletion mark"), deletedAt: device("deletion mark"), updatedAt, rev,
    }),
  ),

  // ── plan and calendar ───────────────────────────────────────────────────────────────────────────────────────
  planBlocks: table(
    fields<BlockRow>()({
      id: key,
      allDay: derived("from the schedule"),
      calendarKind: derived("EVENT or TIME_BLOCK = the server type"),
      calendarResourceId: derived("= id"),
      calendarSchedule: sync("CALENDAR_EVENT"),
      sourceName: unused("no local repository writes it"),
      sourceHref: unused("no local repository writes it"),
      recurrenceKey: derived("set on expanded occurrences only"),
      exceptionRevision: derived("set on expanded occurrences only"),
      title: sync("TIME_BLOCK"),
      start: sync("TIME_BLOCK"),
      end: sync("TIME_BLOCK"),
      scope: derived("from the linked task"),
      kind: sync("TIME_BLOCK", "block-routine-break"),
      taskId: sync("TIME_BLOCK", "project-task-planning"),
      done: derived("follows the linked task"),
      energy: gap("block-energy"),
      calendar: sync("CALENDAR_EVENT"),
      rev,
      updatedAt,
    }),
    "block-routine-break",
    "block-done",
  ),
  planTombstones: local("deletion marks; the deletions themselves are sent"),
  planPriorities: table(fields<PriorityRow>()({ day: sync("DAY_PRIORITIES"), refs: sync("DAY_PRIORITIES", "project-task-planning"), rev, updatedAt })),
  planWorkingHours: table(fields<WorkingHoursRow>()({ key: derived("singleton"), workingHours: sync("WORKING_HOURS"), rev, updatedAt })),
  planDays: table(
    fields<PlanDayRow>()({ date: sync("DAILY_PLAN"), id: key, rev, createdAt: derived("bookkeeping"), updatedAt, items: sync("DAILY_PLAN", "project-task-planning") }),
  ),
  planWeeks: table(
    fields<PlanWeekRow>()({ weekStartDate: sync("WEEKLY_PLAN"), id: key, rev, firstDayOfWeek: derived("account setting"), createdAt: derived("bookkeeping"), updatedAt }),
  ),

  // ── capture and goals ───────────────────────────────────────────────────────────────────────────────────────
  captureInbox: table(
    fields<InboxRow>()({
      id: sync("CAPTURE"),
      voiceFileId: sync("VOICE_CAPTURE"),
      origin: sync("CAPTURE"),
      destinationId: gap("capture-triage"),
      destinationDay: gap("capture-triage"),
      text: sync("CAPTURE"),
      source: sync("CAPTURE"),
      capturedAt: gap("capture-details"),
      state: sync("CAPTURE", "capture-triage"),
      snoozedUntil: sync("CAPTURE"),
      suggested: unused("no local repository writes it"),
      backFromSnooze: derived("from the snooze time"),
      audioSeconds: gap("capture-details"),
      transcriptFailed: unused("no local transcription"),
      processedTo: gap("capture-triage"),
      taskId: gap("capture-triage"),
      rev,
      updatedAt,
      seq: derived("order of capture, from the capture time"),
    }),
  ),
  captureBrainDump: table(fields<BrainDumpRow>()({ day: sync("BRAIN_DUMP"), lines: sync("BRAIN_DUMP"), savedAt: derived("server save time"), rev, updatedAt })),
  captureGoals: table(
    fields<GoalRow>()({
      id: sync("GOAL"),
      title: sync("GOAL"),
      progress: sync("GOAL"),
      status: derived("on track / behind, from progress and dates"),
      nextStep: derived("from the milestones"),
      nextStepDay: derived("from the milestones"),
      behindDays: derived("from dates"),
      lifecycle: sync("GOAL"),
      area: sync("GOAL"),
      target: sync("GOAL"),
      dueDay: sync("GOAL"),
      measure: derived("from the primary metric"),
      milestones: sync("GOAL"),
      keyResults: unused("no local repository writes it"),
      habitIds: derived("from the habit links"),
      money: unused("no local repository writes it"),
      notes: sync("GOAL"),
      completedDay: gap("goal-stamps"),
      managed: sync("GOAL"),
      metrics: sync("GOAL"),
      taskLinks: sync("GOAL", "task-goal-link"),
      habitLinks: sync("GOAL"),
      rev,
      updatedAt,
      order: gap("goal-order"),
    }),
  ),
  captureGoalLog: table(
    fields<GoalLogRow>()({
      id: sync("GOAL_REVIEW"),
      goalId: sync("GOAL_REVIEW"),
      kind: sync("GOAL_REVIEW", "goal-history"),
      reflection: sync("GOAL_REVIEW"),
      percentage: derived("computed by the server for a review"),
      goalRevision: derived("computed by the server for a review"),
      sources: derived("computed by the server for a review"),
      targetText: gap("goal-history"),
      createdAt: derived("time the review reached the server"),
      rev,
      updatedAt,
    }),
    "goal-history",
  ),
  captureLifeAreas: table(
    fields<LifeAreaRow>()({ id: sync("LIFE_AREA"), title: sync("LIFE_AREA"), position: sync("LIFE_AREA"), status: sync("LIFE_AREA"), createdAt: derived("never shown"), rev, updatedAt }),
  ),

  // ── finance ─────────────────────────────────────────────────────────────────────────────────────────────────
  financeTransactions: table(
    fields<TransactionRow>()({
      id: sync("FINANCE_TRANSACTION"),
      kind: sync("FINANCE_TRANSACTION"),
      amountToman: derived("from amountRial"),
      category: sync("FINANCE_TRANSACTION"),
      title: sync("FINANCE_TRANSACTION"),
      day: sync("FINANCE_TRANSACTION"),
      time: sync("FINANCE_TRANSACTION"),
      note: sync("FINANCE_TRANSACTION"),
      amountRial: sync("FINANCE_TRANSACTION"),
      createdAt: gap("finance-stamps"),
      accountId: sync("FINANCE_TRANSACTION"),
      categoryId: sync("FINANCE_TRANSACTION"),
      sourceCaptureId: gap("finance-capture-source"),
      idem: device("double-submit guard of this device"),
      billId: sync("FINANCE_TRANSACTION"),
      occurrenceKey: sync("FINANCE_TRANSACTION"),
      replacesId: sync("FINANCE_TRANSACTION"),
      rootId: derived("first entry of the chain"),
      restoredFromId: sync("FINANCE_TRANSACTION"),
      rev,
      updatedAt,
    }),
  ),
  financeTxHistory: table(
    fields<TxHistoryRow>()({
      id: sync("FINANCE_TRANSACTION"), kind: sync("FINANCE_TRANSACTION"), amountToman: derived("from amountRial"), category: sync("FINANCE_TRANSACTION"),
      title: sync("FINANCE_TRANSACTION"), day: sync("FINANCE_TRANSACTION"), time: sync("FINANCE_TRANSACTION"), note: sync("FINANCE_TRANSACTION"),
      amountRial: sync("FINANCE_TRANSACTION"), createdAt: gap("finance-stamps"), accountId: sync("FINANCE_TRANSACTION"), categoryId: sync("FINANCE_TRANSACTION"),
      sourceCaptureId: gap("finance-capture-source"), idem: device("double-submit guard of this device"), replacesId: sync("FINANCE_TRANSACTION"),
      rootId: derived("first entry of the chain"), restoredFromId: sync("FINANCE_TRANSACTION"), effect: sync("FINANCE_TRANSACTION"),
      state: sync("FINANCE_TRANSACTION"), originalId: sync("FINANCE_TRANSACTION"), reversalId: sync("FINANCE_TRANSACTION"),
      replacementId: sync("FINANCE_TRANSACTION"), billId: sync("FINANCE_TRANSACTION"), occurrenceKey: sync("FINANCE_TRANSACTION"), rev, updatedAt,
    }),
  ),
  financeLedger: table(
    fields<LedgerRow & LedgerChain>()({
      id: sync("FINANCE_TRANSACTION"), type: sync("FINANCE_TRANSACTION"), occurredAt: sync("FINANCE_TRANSACTION"), localDate: sync("FINANCE_TRANSACTION"),
      timezone: sync("FINANCE_TRANSACTION"), note: sync("FINANCE_TRANSACTION"), sourceCaptureId: gap("finance-capture-source"),
      postings: sync("FINANCE_TRANSACTION"), exchangeRate: sync("FINANCE_TRANSACTION"), createdAt: gap("finance-stamps"),
      idem: device("double-submit guard of this device"), rev, updatedAt, effect: sync("FINANCE_TRANSACTION"), state: sync("FINANCE_TRANSACTION"),
      originalId: sync("FINANCE_TRANSACTION"), replacesId: sync("FINANCE_TRANSACTION"), reversalId: sync("FINANCE_TRANSACTION"),
      replacementId: sync("FINANCE_TRANSACTION"), restoredFromId: sync("FINANCE_TRANSACTION"), billId: sync("FINANCE_TRANSACTION"), occurrenceKey: sync("FINANCE_TRANSACTION"), 
    }),
  ),
  financeBudgets: table(
    fields<BudgetRow>()({ id: unused("legacy table"), budgetToman: unused("legacy table"), budgetRial: unused("legacy table"), rev: unused("legacy table"), updatedAt: unused("legacy table") }),
  ),
  financeBills: table(
    fields<BillRow & BillExtras>()({
      id: sync("FINANCE_BILL"), revision: derived("number of versions"), name: sync("FINANCE_BILL"), kind: sync("FINANCE_BILL"), amount: sync("FINANCE_BILL"),
      currency: sync("FINANCE_BILL"), dueDay: sync("FINANCE_BILL"), repeat: sync("FINANCE_BILL"), archived: sync("FINANCE_BILL", "finance-bill-backdate"),
      effectiveFrom: sync("FINANCE_BILL", "finance-bill-backdate"), rev, updatedAt, accountId: sync("FINANCE_BILL"), timezone: sync("FINANCE_BILL"),
    }),
  ),
  financeBillVersions: table(
    fields<BillVersionRow>()({
      id: derived("bill id and number"), billId: sync("FINANCE_BILL"), seq: derived("order of the versions"), effectiveFrom: sync("FINANCE_BILL"),
      current: derived("latest version"), name: sync("FINANCE_BILL"), amount: sync("FINANCE_BILL"), currency: sync("FINANCE_BILL"),
      dueDay: sync("FINANCE_BILL"), repeat: sync("FINANCE_BILL"), archived: sync("FINANCE_BILL"),
    }),
  ),
  financeBillPayments: table(
    fields<BillPaymentRow & PaymentExtras>()({
      id: derived("bill and occurrence"), billId: sync("FINANCE_TRANSACTION"), key: sync("FINANCE_TRANSACTION"), paidAt: sync("FINANCE_TRANSACTION"),
      transactionId: derived("the posted entry"), versionSeq: device("send order of this device: the bill version the payment was made against"), rev, updatedAt,
    }),
  ),
  financeAccounts: table(
    fields<AccountRow>()({
      id: sync("FINANCE_ACCOUNT"), name: sync("FINANCE_ACCOUNT"), currency: sync("FINANCE_ACCOUNT"), scale: derived("of the currency"),
      archived: sync("FINANCE_ACCOUNT"), createdAt: gap("finance-stamps"), idem: device("double-submit guard of this device"), rev, updatedAt,
    }),
  ),
  financeCategories: table(
    fields<CategoryRow>()({
      id: sync("FINANCE_CATEGORY"), name: sync("FINANCE_CATEGORY"), kind: sync("FINANCE_CATEGORY"), position: sync("FINANCE_CATEGORY"),
      archived: sync("FINANCE_CATEGORY"), createdAt: derived("server creation time"), idem: device("double-submit guard of this device"), rev, updatedAt,
    }),
  ),
  financeBudgetDefs: table(
    fields<BudgetDefRow>()({
      id: sync("FINANCE_BUDGET"), name: sync("FINANCE_BUDGET"), currency: sync("FINANCE_BUDGET"), scale: derived("of the currency"),
      limit: sync("FINANCE_BUDGET"), categoryId: sync("FINANCE_BUDGET"), period: sync("FINANCE_BUDGET"), timezone: sync("FINANCE_BUDGET"),
      calendar: sync("FINANCE_BUDGET"), firstDayOfWeek: sync("FINANCE_BUDGET"), archived: sync("FINANCE_BUDGET"), createdAt: gap("finance-stamps"),
      idem: device("double-submit guard of this device"), rev, updatedAt,
    }),
  ),
  financeBudgetPeriods: table(
    fields<BudgetPeriodRow>()({
      id: sync("FINANCE_BUDGET_PERIOD"), budgetId: sync("FINANCE_BUDGET_PERIOD"), startDate: sync("FINANCE_BUDGET_PERIOD"),
      endDate: sync("FINANCE_BUDGET_PERIOD"), currency: sync("FINANCE_BUDGET_PERIOD"), scale: derived("of the currency"),
      limit: sync("FINANCE_BUDGET_PERIOD"), categoryId: sync("FINANCE_BUDGET_PERIOD"), timezone: sync("FINANCE_BUDGET_PERIOD"),
      calendar: sync("FINANCE_BUDGET_PERIOD"), firstDayOfWeek: sync("FINANCE_BUDGET_PERIOD"), createdAt: derived("server creation time"),
      idem: device("double-submit guard of this device"), rev, updatedAt,
    }),
  ),
  financeSavings: table(
    fields<SavingsRow>()({
      id: sync("FINANCE_SAVINGS_GOAL"), revisionId: derived("server revision id"), name: sync("FINANCE_SAVINGS_GOAL"),
      currency: sync("FINANCE_SAVINGS_GOAL"), scale: derived("of the currency"), target: sync("FINANCE_SAVINGS_GOAL"),
      mode: sync("FINANCE_SAVINGS_GOAL"), accountId: sync("FINANCE_SAVINGS_GOAL"),
      manualAmount: sync("FINANCE_SAVINGS_GOAL"), archived: sync("FINANCE_SAVINGS_GOAL"), createdAt: gap("finance-stamps"),
      idem: device("double-submit guard of this device"), rev, updatedAt,
    }),
  ),
  financeSavingsVersions: table(
    fields<SavingsVersionRow>()({
      id: derived("revision id"), goalId: sync("FINANCE_SAVINGS_GOAL"), revisionId: derived("server revision id"), name: sync("FINANCE_SAVINGS_GOAL"),
      currency: sync("FINANCE_SAVINGS_GOAL"), scale: derived("of the currency"), target: sync("FINANCE_SAVINGS_GOAL"),
      mode: sync("FINANCE_SAVINGS_GOAL"), accountId: sync("FINANCE_SAVINGS_GOAL"), manualAmount: sync("FINANCE_SAVINGS_GOAL"),
      archived: sync("FINANCE_SAVINGS_GOAL"), createdAt: derived("of the goal"), rev, updatedAt,
    }),
    "finance-savings-history",
  ),

  // ── habits, routines, reminders ─────────────────────────────────────────────────────────────────────────────
  habits: table(
    fields<HabitRow>()({
      id: sync("HABIT"),
      title: sync("HABIT"),
      pinned: gap("habit-pinned"),
      doneDays: sync("HABIT_ENTRY"),
      restWeekdays: sync("HABIT"),
      icon: sync("HABIT"),
      area: sync("HABIT"),
      startDay: sync("HABIT", "habit-unit"),
      skippedDays: sync("HABIT_ENTRY"),
      restDays: sync("HABIT_ENTRY"),
      target: sync("HABIT", "habit-unit"),
      amounts: sync("HABIT_ENTRY"),
      timeOfDay: sync("HABIT"),
      preferredTime: sync("HABIT"),
      reminder: sync("HABIT"),
      archived: sync("HABIT"),
      rev,
      updatedAt,
      rank: gap("habit-order"),
      reminderArmedAt: device("when this device's reminder may fire"),
    }),
  ),
  habitRoutines: table(
    fields<RoutineRow>()({
      id: sync("ROUTINE"), rev, updatedAt, createdAt: gap("habit-order", "routine-times"), title: sync("ROUTINE"), habitIds: sync("ROUTINE"),
      archived: sync("ROUTINE"), schedule: sync("ROUTINE"),
    }),
  ),
  habitRoutineDays: table(
    fields<RoutineDayRow>()({
      id: derived("routine and day"), routineId: sync("ROUTINE_RUN"), date: sync("ROUTINE_RUN"), rev, updatedAt, state: sync("ROUTINE_RUN"),
      revision: derived("server run revision"), scheduledAt: gap("routine-times"), startedAt: gap("routine-times"), completedAt: gap("routine-times"),
    }),
  ),
  habitReminders: table(
    fields<ReminderRow>()({
      id: sync("REMINDER"), title: sync("REMINDER"), body: sync("REMINDER"), taskId: sync("REMINDER", "project-task-planning"),
      schedule: sync("REMINDER"), channels: sync("REMINDER"), urgent: sync("REMINDER"), state: sync("REMINDER"), rev, updatedAt,
      nextAt: derived("computed from the schedule"), armedAt: device("when this device may fire it"),
    }),
  ),
  habitReminderFires: local("which reminders this device has already shown"),
  habitEntryRevisions: table(
    fields<EntryRevisionRow>()({
      id: gap("habit-history"), habitId: gap("habit-history"), localDate: gap("habit-history"), rev: gap("habit-history"),
      kind: gap("habit-history"), state: gap("habit-history"), value: gap("habit-history"), recordedAt: gap("habit-history"),
    }),
  ),

  // ── notes, journal, mood ────────────────────────────────────────────────────────────────────────────────────
  notesJournal: table(fields<JournalRow>()({ id: sync("JOURNAL"), rev, updatedAt, entry: sync("JOURNAL") })),
  notesTombstones: local("deletion marks; the deletions themselves are sent"),
  notesNotes: table(fields<NoteRow>()({ id: sync("NOTE"), rev, updatedAt, note: sync("NOTE") })),
  notesFolders: table(fields<FolderRow>()({ id: sync("NOTE_FOLDER"), rev, updatedAt, folder: sync("NOTE_FOLDER") })),
  notesRevisions: table(fields<NoteRevisionRow>()({ id: gap("writing-history"), noteId: gap("writing-history"), note: gap("writing-history") })),
  notesJournalRecords: table(
    fields<JournalRecordRow>()({
      id: sync("JOURNAL"), day: sync("JOURNAL"), rev, updatedAt, createdAt: gap("writing-stamps"), recordedAt: derived("server save time"),
      deleted: sync("JOURNAL"), title: sync("JOURNAL"), content: sync("JOURNAL"), timezone: gap("journal-record-zone"),
    }),
  ),
  notesJournalRevisions: table(
    fields<JournalRevisionRow>()({
      id: gap("writing-history"), ref: gap("writing-history"), rev: gap("writing-history"), at: gap("writing-history"),
      deleted: gap("writing-history"), entry: gap("writing-history"), free: gap("writing-history"),
    }),
  ),

  // ── focus ───────────────────────────────────────────────────────────────────────────────────────────────────
  focusSession: local("the running timer of this device"),
  focusPending: local("this device's queue of cycles not yet recorded; each becomes a synced time entry"),
  focusDay: table(
    fields<FocusDayRow>()({ day: gap("focus-count-only"), cycle: device("Pomodoro position of this device's timer"), extra: gap("focus-count-only"), rev, updatedAt }),
  ),
  timeEntry: table(
    fields<TimeEntryRow>()({
      id: sync("TIME_ENTRY"), opId: sync("TIME_ENTRY"), day: derived("from the end instant"), days: derived("from the span"),
      startAt: sync("TIME_ENTRY"), endAt: sync("TIME_ENTRY"), startMs: derived("= startAt"), endMs: derived("= endAt"),
      durationMs: derived("end - start"), timezone: sync("TIME_ENTRY"), cycle: gap("focus-count-only"),
      taskId: sync("TIME_ENTRY", "focus-task-link"), source: derived("constant"), rev, updatedAt,
    }),
  ),
  focusMeta: local("import / adoption marks of this device"),

  // ── review and notification settings ────────────────────────────────────────────────────────────────────────
  reviewWeekly: table(fields<ReviewRow>()({ id: sync("PLANNING_REVIEW"), rev, updatedAt, review: sync("PLANNING_REVIEW") })),
  settingsNotificationPrefs: table(
    fields<NotificationPrefsRow>()({
      key: derived("singleton"), rev, updatedAt, inApp: sync("NOTIFICATION_PREFERENCE"),
      quietStart: sync("NOTIFICATION_PREFERENCE"), quietEnd: sync("NOTIFICATION_PREFERENCE"),
    }),
  ),
  settingsNotifications: local("read / dismissed / snoozed marks of notifications this device itself showed"),

  // ── projects ────────────────────────────────────────────────────────────────────────────────────────────────
  projects: table(
    fields<ProjectRow & ProjectExtras>()({
      id: sync("PROJECT"), rev, updatedAt,
      status: sync("PROJECT"),
      held: derived("from the server membership"),
      deletedAt: gap("project-delete-restore"),
      name: sync("PROJECT"), key: sync("PROJECT"), initials: gap("project-settings"), tint: sync("PROJECT"), description: sync("PROJECT"),
      template: gap("project-settings"), startDate: sync("PROJECT"), endDate: sync("PROJECT"), health: gap("project-settings"),
      statusNote: sync("PROJECT"), manualStatus: sync("PROJECT"), capacityHours: gap("project-settings"), createdAt: gap("project-stamps"),
      lifecycleAt: gap("project-stamps"), openedAt: device("recently opened on this device"),
      serverDeleted: derived("server state"), remote: device("cache of the server membership"),
      syncColor: device("server colour behind the local tint"),
    }),
  ),
  projectWorkflows: table(fields<ProjectWorkflowRow>()({ projectId: gap("project-workflow"), rev, updatedAt, workflow: gap("project-workflow", "project-workflow-extras") })),
  projectWorkflowDrafts: table(fields<ProjectWorkflowDraftRow>()({ projectId: gap("project-workflow"), rev, updatedAt, draft: gap("project-workflow") })),
  projectFields: table(
    fields<ProjectFieldRow>()({ id: sync("PROJECT_FIELD"), projectId, position: gap("project-order"), rev, updatedAt, field: sync("PROJECT_FIELD", "project-field-extras") }),
  ),
  projectHolds: local("this device's hold of a Project that became shared"),
  projectTasks: table(
    fields<ProjectTaskRow>()({
      id: sync("PROJECT_TASK"), projectId, title: sync("PROJECT_TASK"), statusId: sync("PROJECT_TASK", "project-workflow"),
      phaseId: sync("PROJECT_TASK"), milestoneId: sync("PROJECT_TASK", "project-task-milestone"), assignees: derived("always the one local person"),
      priority: sync("PROJECT_TASK"), due: sync("PROJECT_TASK"), start: sync("PROJECT_TASK"), estimateHours: sync("PROJECT_TASK"),
      order: sync("PROJECT_TASK"), createdAt: gap("project-stamps"), completedAt: gap("project-stamps"), startedAt: gap("project-task-extras"),
      statusBeforeDone: derived("only where a reopen on this device goes back to"), modifiedAt: updatedAt, rev, updatedAt,
    }),
  ),
  projectTaskTombstones: table(
    fields<ProjectTaskTombstone>()({
      id: sync("PROJECT_TASK"), projectId, deletedAt: device("local undo window"), reason: device("local undo"),
      row: gap("project-task-restore"), personal: gap("project-task-restore"), personalRev: rev, blocks: gap("project-task-restore"), rev, updatedAt,
    }),
  ),
  projectTaskDetails: table(
    fields<ProjectTaskDetailRow>()({ id: derived("task id"), projectId, subtasks: gap("project-task-subtasks"), showInCalendar: gap("project-task-extras"), rev, updatedAt }),
  ),
  projectTaskComments: table(
    fields<ProjectTaskCommentRow>()({
      id: sync("PROJECT_COMMENT"), projectId, taskId: sync("PROJECT_COMMENT"), authorId: derived("server actor"), at: gap("project-stamps"),
      body: sync("PROJECT_COMMENT"), versions: gap("project-comment-history"), rev, updatedAt,
    }),
  ),
  projectTaskDeps: table(
    fields<ProjectTaskDepRow>()({
      id: sync("PROJECT_DEPENDENCY"), projectId, predecessorId: sync("PROJECT_DEPENDENCY"), successorId: sync("PROJECT_DEPENDENCY"),
      type: sync("PROJECT_DEPENDENCY", "project-dependency-type"), lagDays: sync("PROJECT_DEPENDENCY"), rev, updatedAt,
    }),
    "project-dependency-type",
  ),
  projectImportBatches: local("undo window of a CSV import on this device"),
  projectTaskChecklists: table(fields<ProjectTaskChecklistRow>()({ id: derived("task id"), projectId, items: sync("PROJECT_CHECKLIST"), rev, updatedAt })),
  projectTaskWorkLogs: table(
    fields<ProjectTaskWorkLogRow>()({
      id: sync("PROJECT_WORK_LOG"), projectId, taskId: sync("PROJECT_WORK_LOG"), startedAt: sync("PROJECT_WORK_LOG"), endedAt: sync("PROJECT_WORK_LOG"),
      seconds: derived("end - start"), voided: sync("PROJECT_WORK_LOG"), rev, updatedAt,
    }),
  ),
  projectTaskFieldValues: table(
    fields<ProjectTaskFieldValueRow>()({
      id: derived("task and field"), projectId, taskId: sync("PROJECT_FIELD_VALUE"), fieldId: sync("PROJECT_FIELD_VALUE"), value: sync("PROJECT_FIELD_VALUE"), rev, updatedAt,
    }),
  ),
  projectPhases: table(
    fields<PhaseRow>()({ id: sync("PHASE"), projectId, name: sync("PHASE"), start: sync("PHASE"), end: sync("PHASE"), position: sync("PHASE"), rev, updatedAt }),
  ),
  projectMilestones: table(
    fields<MilestoneRow>()({ id: sync("MILESTONE"), projectId, title: sync("MILESTONE"), due: sync("MILESTONE"), phaseId: sync("MILESTONE"), done: sync("MILESTONE"), rev, updatedAt }),
  ),
  projectRisks: table(
    fields<RiskRow>()({
      id: sync("PROJECT_RISK"), projectId, seq: derived("server register code"), kind: sync("PROJECT_RISK"), title: sync("PROJECT_RISK"),
      severity: sync("PROJECT_RISK"), probability: sync("PROJECT_RISK"), probabilityPercent: sync("PROJECT_RISK"),
      status: sync("PROJECT_RISK", "project-risk-extras"), ownerId: derived("the one local person"), raisedById: derived("server actor"),
      raisedAt: gap("project-stamps"), mitigation: sync("PROJECT_RISK"), description: sync("PROJECT_RISK"),
      checklist: sync("PROJECT_RISK", "project-risk-extras"), milestoneId: gap("project-risk-extras"), taskIds: gap("project-risk-extras"),
      reviewBy: gap("project-risk-extras"), trigger: gap("project-risk-extras"), fromRiskId: sync("PROJECT_RISK"), issueId: sync("PROJECT_RISK"),
      closeReason: sync("PROJECT_RISK"), closeNote: sync("PROJECT_RISK"), rev, updatedAt,
    }),
  ),
  projectRiskHistory: table(
    fields<RiskHistoryRow>()({
      id: gap("project-risk-history"), projectId, riskId: gap("project-risk-history"), at: gap("project-risk-history"), actorId: gap("project-risk-history"),
      field: gap("project-risk-history"), from: gap("project-risk-history"), to: gap("project-risk-history"), rev, updatedAt,
    }),
  ),
  projectRiskComments: table(
    fields<RiskCommentRow>()({
      id: sync("PROJECT_COMMENT"), projectId, riskId: sync("PROJECT_COMMENT"), at: gap("project-stamps"), authorId: derived("server actor"),
      body: sync("PROJECT_COMMENT"), rev, updatedAt,
    }),
  ),
  projectGoals: table(
    fields<ProjectGoalRow>()({
      id: sync("PROJECT_GOAL"), projectId, createdAt: gap("project-stamps"), title: sync("PROJECT_GOAL"), horizon: sync("PROJECT_GOAL"),
      description: sync("PROJECT_GOAL"), status: sync("PROJECT_GOAL"), progress: sync("PROJECT_GOAL"), milestoneId: sync("PROJECT_GOAL"), rev, updatedAt,
    }),
    "project-goal-delete",
  ),
  projectActivity: table(
    fields<ActivityRow>()({
      id: gap("project-activity"), projectId, at: gap("project-activity"), actorId: gap("project-activity"), kind: gap("project-activity"),
      health: gap("project-activity"), note: gap("project-activity"), task: gap("project-activity"), status: gap("project-activity"),
      from: gap("project-activity"), to: gap("project-activity"), title: gap("project-activity"), due: gap("project-activity"), rev, updatedAt,
    }),
  ),
  projectCapacity: table(
    fields<CapacityRow>()({ id: derived("project and person"), projectId, personId: derived("the one local person"), template: sync("PROJECT_CAPACITY_TEMPLATE"), rev, updatedAt }),
  ),
  projectAllocations: table(
    fields<AllocationRow>()({
      id: gap("project-allocation"), projectId, taskId: gap("project-allocation"), personId: gap("project-allocation"), date: gap("project-allocation"),
      plannedMinutes: gap("project-allocation"), rev, updatedAt,
    }),
  ),
  projectMemberAssignments: table(
    fields<MemberAssignmentRow>()({
      id: sync("PROJECT_MEMBER_ASSIGNMENT"), projectId, personId: derived("the one local person"), target: sync("PROJECT_MEMBER_ASSIGNMENT"),
      revokedAt: sync("PROJECT_MEMBER_ASSIGNMENT"), rev, updatedAt,
    }),
  ),
  projectDocuments: table(
    fields<DocumentRow>()({
      id: sync("PROJECT_DOCUMENT"), projectId, title: sync("PROJECT_DOCUMENT"), body: sync("PROJECT_DOCUMENT"), createdAt: gap("project-stamps"),
      retiredAt: sync("PROJECT_DOCUMENT"), version: derived("counts the versions"), rev, updatedAt,
    }),
  ),
  projectDocumentVersions: table(
    fields<DocumentVersionRow>()({
      id: derived("document and number"), projectId, documentId: sync("PROJECT_DOCUMENT_VERSION"), version: sync("PROJECT_DOCUMENT_VERSION", "project-document-versions"),
      title: sync("PROJECT_DOCUMENT_VERSION", "project-document-versions"), body: sync("PROJECT_DOCUMENT_VERSION", "project-document-versions"),
      at: derived("server publish time"), actorId: derived("server actor"), rev, updatedAt,
    }),
  ),

  // ── files and voice ─────────────────────────────────────────────────────────────────────────────────────────
  localFiles: table(
    fields<LocalFileRow>()({
      id: sync("FILE"), ownerType: sync("FILE_LINK"), ownerId: sync("FILE_LINK"), folderId: sync("PROJECT_FILE"), name: sync("FILE"),
      mime: sync("FILE"), sizeBytes: sync("FILE"), sha256: sync("FILE"), version: sync("FILE", "file-versions"), versions: sync("FILE", "file-versions"),
      scan: device("local files are not scanned"), rev, createdAt: gap("file-stamps"), updatedAt,
      removed: device("10 second undo window"), removedUntil: device("10 second undo window"),
    }),
  ),
  localFileBlobs: table(fields<LocalFileBlobRow>()({ id: derived("new per device"), fileId: sync("FILE"), sizeBytes: sync("FILE"), sha256: sync("FILE"), bytes: sync("FILE") })),
  localFileFolders: table(
    fields<LocalFileFolderRow>()({
      id: sync("PROJECT_FILE_FOLDER"), projectId: sync("PROJECT_FILE_FOLDER"), name: sync("PROJECT_FILE_FOLDER"), nameKey: derived("lower-cased name"),
      rev, createdAt: gap("file-stamps"), updatedAt,
    }),
  ),
  localTaskFileLinks: table(
    fields<LocalTaskFileLinkRow>()({
      id: derived("task and file"), taskId: sync("FILE_LINK", "file-project-link"), fileId: sync("FILE_LINK", "file-project-link"), attachedAt: gap("file-stamps"), rev,
    }),
    "file-project-link",
  ),
  localVoiceCaptures: table(
    fields<LocalVoiceCaptureRow>()({
      id: derived("new per device"), fileId: sync("FILE"), durationMs: derived("read from the WAV bytes"), sampleRate: derived("read from the WAV bytes"),
      createdAt: gap("file-stamps"), updatedAt, rev,
    }),
  ),

  // ── sync and backup bookkeeping ─────────────────────────────────────────────────────────────────────────────
  syncState: local("link, cursors and lease of this device"),
  syncRecords: local("server revisions seen by this device"),
  syncOps: local("requests being sent by this device"),
  syncIds: local("local to server id mapping of this database"),
  syncRecovery: local("copies set aside on this device, waiting for the person's decision here"),
  backupDirtyCarry: local("unsent-work marks of a restore into this database"),
  backupJournal: local("restore journal of this database"),
};

// ── nested values ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Objects stored inside a field; keyed by "table.path" ([] = every element, {} = every value). */
export const NESTED_COVERAGE: Readonly<Record<string, FieldMap>> = {
  "planBlocks.calendar": fields<CalendarExtras>()({
    description: sync("CALENDAR_EVENT"), status: sync("CALENDAR_EVENT"), createdAt: derived("server creation time"),
    recurrence: sync("CALENDAR_EVENT", "calendar-recurrence-edit"), exceptions: sync("CALENDAR_EVENT", "calendar-recurrence-edit"),
    splitBefore: sync("CALENDAR_EVENT", "calendar-recurrence-edit"), previousSeriesId: sync("CALENDAR_EVENT"),
    fromKey: derived("from the split"), selectedTaskRevision: derived("local task revision"),
  }),
  "planBlocks.calendar.exceptions{}": fields<OccurrenceException>()({
    rev, status: sync("CALENDAR_EVENT", "calendar-recurrence-edit"), title: sync("CALENDAR_EVENT", "calendar-recurrence-edit"),
    description: sync("CALENDAR_EVENT", "calendar-recurrence-edit"), schedule: sync("CALENDAR_EVENT", "calendar-recurrence-edit"),
  }),
  "planDays.items[]": fields<PlanItemRow>()({
    id: derived("server item id"), taskId: sync("DAILY_PLAN"), selectedTaskRevision: derived("local task revision"), plannedMinutes: sync("DAILY_PLAN"),
    rev, createdAt: derived("bookkeeping"), updatedAt,
  }),
  "captureGoals.milestones[]": fields<GoalMilestoneRow>()({
    id: sync("GOAL"), title: sync("GOAL"), dueDay: sync("GOAL"), doneDay: sync("GOAL", "goal-stamps"), nextAction: gap("goal-next-action"),
    weight: sync("GOAL"), contributes: sync("GOAL"),
  }),
  "captureGoals.metrics[]": fields<GoalMetricRow>()({
    id: sync("GOAL"), title: sync("GOAL"), unit: sync("GOAL"), baseline: sync("GOAL"), target: sync("GOAL"), current: sync("GOAL"),
    contributes: sync("GOAL"), weight: sync("GOAL"), primary: sync("GOAL", "goal-metric-primary"),
    createdAt: derived("server creation time"), updatedAt: derived("server change time"),
  }),
  "captureGoals.taskLinks{}": fields<GoalTaskLinkMeta & LinkExtras>()({
    weight: sync("GOAL"), contributes: sync("GOAL"), sourceRevision: derived("server"), createdAt: derived("server"), updatedAt: derived("server"),
    shared: derived("the task row names another goal"),
  }),
  "captureGoals.habitLinks[]": fields<GoalHabitLinkRow>()({
    id: derived("server link id"), habitId: sync("GOAL"), sourceRevision: derived("server"), from: sync("GOAL"), to: sync("GOAL"),
    weight: sync("GOAL"), contributes: sync("GOAL"), createdAt: derived("server"), updatedAt: derived("server"),
  }),
  "captureBrainDump.lines[]": fields<BrainDumpRow["lines"][number]>()({
    id: sync("BRAIN_DUMP"), text: sync("BRAIN_DUMP"), sortedTo: sync("BRAIN_DUMP"), sortedDay: sync("BRAIN_DUMP"), taskId: sync("BRAIN_DUMP"),
    inboxItemId: sync("BRAIN_DUMP"), struck: sync("BRAIN_DUMP"),
  }),
  "reviewWeekly.review": fields<ReviewRow["review"]>()({
    week: derived("= id"), step: sync("PLANNING_REVIEW"), wins: sync("PLANNING_REVIEW"), priorities: sync("PLANNING_REVIEW"),
    routes: sync("PLANNING_REVIEW"), wentWell: sync("PLANNING_REVIEW"), slipped: sync("PLANNING_REVIEW"), change: sync("PLANNING_REVIEW"),
    completedAt: sync("PLANNING_REVIEW"), updatedAt: derived("server save time"),
  }),
  "notesJournal.entry": fields<JournalRow["entry"]>()({
    day: sync("JOURNAL"), mood: sync("MOOD"), energy: sync("MOOD"), checkedInAt: gap("writing-stamps"), wentWell: sync("JOURNAL"),
    text: sync("JOURNAL"), prompts: sync("JOURNAL"), tags: sync("JOURNAL"), updatedAt: derived("server save time"),
  }),
  "notesNotes.note": fields<NoteDto>()({
    id: sync("NOTE"), revisionId: derived("local revision"), previousRevisionId: derived("local history"), spaceId: derived("local constant"),
    createdByUserId: derived("local constant"), revision: rev, current: derived("local history"), createdAt: gap("writing-stamps"),
    recordedAt: derived("local save time"), title: sync("NOTE"), content: sync("NOTE"), folderId: sync("NOTE"),
    taskId: sync("NOTE", "project-task-planning"), goalId: sync("NOTE"), state: sync("NOTE"),
  }),
  "notesFolders.folder": fields<FolderDto>()({
    id: sync("NOTE_FOLDER"), spaceId: derived("local constant"), createdByUserId: derived("local constant"), revision: rev,
    createdAt: derived("server creation time"), updatedAt: derived("server change time"), title: sync("NOTE_FOLDER"),
    parentId: sync("NOTE_FOLDER"), position: sync("NOTE_FOLDER"), state: sync("NOTE_FOLDER"),
  }),
  "localFiles.versions[]": fields<LocalFileVersion>()({
    version: gap("file-versions"), blobId: derived("new per device"), sizeBytes: sync("FILE"), sha256: sync("FILE"), mime: sync("FILE"),
    name: sync("FILE"), at: gap("file-stamps"), note: gap("file-version-notes"), restoredFrom: gap("file-version-notes"),
  }),
  "financeLedger.postings[]": fields<PostingRow>()({
    id: derived("server posting id"), accountId: sync("FINANCE_TRANSACTION"), currency: sync("FINANCE_TRANSACTION"), scale: derived("of the currency"),
    amount: sync("FINANCE_TRANSACTION"), role: sync("FINANCE_TRANSACTION"), categoryId: sync("FINANCE_TRANSACTION"),
  }),
  "projectWorkflows.workflow": fields<ProjectWorkflowRow["workflow"]>()({
    version: derived("publish count"), statuses: gap("project-workflow"), transitions: gap("project-workflow"), name: gap("project-workflow"),
    publishedAt: gap("project-workflow"), publishedBy: derived("server actor"), transitionRoles: gap("project-workflow-extras"),
    wipLimits: gap("project-workflow-extras"),
  }),
  "projectWorkflowDrafts.draft": fields<ProjectWorkflowDraftRow["draft"]>()({
    version: derived("publish count"), basedOn: derived("publish count"), statuses: gap("project-workflow"), transitions: gap("project-workflow"),
    approvals: gap("project-workflow"),
  }),
  "projectFields.field": fields<ProjectFieldRow["field"]>()({
    id: sync("PROJECT_FIELD"), name: sync("PROJECT_FIELD"), type: sync("PROJECT_FIELD", "project-field-extras"), options: sync("PROJECT_FIELD"),
    min: sync("PROJECT_FIELD"), max: sync("PROJECT_FIELD"), appliesTo: gap("project-field-extras"), required: gap("project-field-extras"),
  }),
  "projectRisks.checklist[]": fields<NonNullable<RiskRow["checklist"]>[number]>()({
    id: sync("PROJECT_RISK"), text: sync("PROJECT_RISK"), done: sync("PROJECT_RISK"), person: gap("project-risk-extras"),
    doneOn: gap("project-risk-extras"), due: gap("project-risk-extras"), taskId: gap("project-risk-extras"),
  }),
};

// ── browser storage outside the database ──────────────────────────────────────────────────────────────────────────

/** Every key the app writes in localStorage / sessionStorage / cookies, by what is in it. */
export const STORAGE_COVERAGE: Readonly<Record<string, Entry>> = {
  "planexa.local.prefs": gap("settings-account", "settings-app"),
  "planexa.local.planner": gap("settings-app", "settings-focus", "settings-account"),
  "mp-preferences": device("cookie of the online app; read once as a fallback"),
  "mp-planner": device("cookie of the online app; read once as a fallback"),
  "planexa.local.theme": device("light or dark on this screen"),
  "mp-calendar-hidden-layers": device("what this screen currently hides"),
  "mp-overview-slot-dismissals": device("prompts closed on this device"),
  "mp-task-create-more": device("whether a form section is open"),
  "planexa.local.accountHint": device("which account was used here"),
  "planexa.local.tabId": device("identity of one tab"),
  "mp-focus-session": device("running timer (online app and legacy)"),
  "mp-focus-pending-entries": device("unrecorded cycles (online app and legacy)"),
  "mp-focus-server": device("mirror of the online timer"),
  "mp-focus-legacy-state": device("legacy import mark"),
  "mp-calendar-layers": device("change event name for the hidden calendar layers"),
  "mp-msg-search-history": device("recent message searches on this device (online app)"),
  "mp-sheet-opened": device("history mark of an open sheet"),
  "planexa-local": device("channel between the tabs of this browser"),
  "planexa-local:msg": device("message between the tabs of this browser"),
  "planexa-local:update-later:": device("app update postponed in this tab"),
  "planexa-local-": device("name prefix of this device's databases"),
  "planexa-local-registry": device("list of the profiles on this device"),
  "planexa-local-change": device("change notice between tabs"),
  "planexa-local-tab:": device("lock name of one tab"),
  "planner.push.device": device("push subscription of this browser"),
  "company-scope:": device("department filter of one tab (online app)"),
};

/** `Preferences` (planexa.local.prefs). */
export const PREFERENCES_COVERAGE = fields<Preferences>()({
  locale: gap("settings-account"), direction: derived("from the language"), digits: gap("settings-app"),
  currency: gap("settings-app"), calendar: gap("settings-account"),
});

/** `PlannerSettings` (planexa.local.planner). */
export const PLANNER_COVERAGE = fields<PlannerSettings>()({
  version: derived("format version"), modules: gap("settings-app"), week: gap("settings-app"), workHours: gap("settings-app"),
  planning: gap("settings-app"), weeklyReview: gap("settings-app"), focus: gap("settings-focus"), privacy: gap("settings-app"),
  insights: gap("settings-app"),
});

// ── gaps that are behaviour, not a field ────────────────────────────────────────────────────────────────────────

/** Things a field map cannot show. They count as gaps until they are implemented. */
export const BEHAVIOUR_GAPS: readonly GapId[] = [
  "file-target", "saved-filters", "comment-targets", "cancelled-column", "milestone-other-phase", "routine-time-zone",
  "reminder-deleted-task", "planning-review-daily",
];

/**
 * Every "waiting / not synced" reason an adapter can give (a fragment of its text), and the gap it is. "transient" =
 * it goes away by itself (an upload or a parent still on its way). The guard test reads the adapters and fails on a
 * reason that is not here.
 */
export const WAITING_REASONS: Readonly<Record<string, GapId | "transient">> = {
  "Time blocks of Project tasks": "project-task-planning",
  "A day plan with a Project task": "project-task-planning",
  "Priorities that name a Project task": "project-task-planning",
  "A reminder of a Project task": "project-task-planning",
  "A note linked to a Project task": "project-task-planning",
  "The task of this reminder was deleted": "reminder-deleted-task",
  "add or remove the repeat rule": "calendar-recurrence-edit",
  "move the start of an existing series": "calendar-recurrence-edit",
  "edit a series that was already split": "calendar-recurrence-edit",
  "end a series at a past occurrence": "calendar-recurrence-edit",
  "bring a cancelled occurrence back": "calendar-recurrence-edit",
  "takes no edit of a past occurrence": "calendar-recurrence-edit",
  "A habit's type and unit": "habit-unit",
  "The routine's time zone differs": "routine-time-zone",
  "Sorting a capture": "capture-triage",
  "the cloud keeps this time without the task link": "focus-task-link",
  "A timer entry cannot be changed": "focus-task-link",
  "project-delete-needs-password": "project-delete-restore",
  "project-not-here": "transient",
  "versions-not-synced": "file-versions",
  "upload-blocked:": "transient",
  "upload-pending": "transient",
  "upload-not-finished": "transient",
  "server-rejected-upload": "transient",
  "not-downloaded": "transient",
  "file-not-downloaded": "transient",
  "file-not-on-this-device": "transient",
  "file-not-uploaded": "transient",
  "file-still-used": "transient",
  "folder-not-empty-on-server": "transient",
  "delete-in-undo-window": "transient",
  "detach-not-supported": "file-project-link",
  "project-file-link-not-supported": "file-project-link",
  "target-not-supported": "file-target",
  // adapters/projects-device.ts
  health: "project-settings",
  "capacity-hours": "project-settings",
  "review-or-blocked-status": "project-workflow-extras",
  "cancelled-status": "cancelled-column",
  "milestone-change": "project-task-milestone",
  "milestone-of-another-phase": "milestone-other-phase",
  time: "project-task-extras",
  "cleared-date": "project-task-extras",
  duration: "project-task-extras",
  energy: "task-project-copy",
  context: "task-project-copy",
  notes: "task-notes",
  checklist: "task-project-copy",
  labels: "task-project-copy",
  links: "task-links",
  category: "task-project-copy",
  goalId: "task-goal-link",
  trigger: "project-risk-extras",
  "review-date": "project-risk-extras",
  "milestone-link": "project-risk-extras",
  "task-links": "project-risk-extras",
  "checklist-details": "project-risk-extras",
  "watching-status": "project-risk-extras",
  subtasks: "project-task-subtasks",
  "hidden-from-calendar": "project-task-extras",
  "dependency-type": "project-dependency-type",
  "milestone-dependency": "project-dependency-type",
  "url-format": "project-field-extras",
  "required-flag": "project-field-extras",
  "applies-to": "project-field-extras",
  "older-versions": "project-document-versions",
  "workflow-changes": "project-workflow",
  "workflow-draft": "project-workflow",
  allocation: "project-allocation",
  "risk-history": "project-risk-history",
  // The file on this device is damaged (nothing to send), and the scan mark of local files (not a reason).
  "damaged-bytes": "transient",
  "missing-bytes": "transient",
  "not-scanned-local": "transient",
  "activity-log": "project-activity",
};

// ── summary ───────────────────────────────────────────────────────────────────────────────────────────────────────

const gapsOf = (entry: Entry): readonly GapId[] => (entry.status === "synced" || entry.status === "gap" ? entry.gaps : []);

/** Every place a gap is recorded, as "where:gap", sorted. */
export function knownGaps(): string[] {
  const out: string[] = [];
  const add = (where: string, map: FieldMap) => {
    for (const [name, entry] of Object.entries(map)) for (const id of gapsOf(entry)) out.push(`${where}.${name}:${id}`);
  };
  for (const [name, value] of Object.entries(TABLE_COVERAGE)) {
    for (const id of value.rowGaps) out.push(`${name}:${id}`);
    add(name, value.fields);
  }
  for (const [path, map] of Object.entries(NESTED_COVERAGE)) add(path, map);
  add("storage", STORAGE_COVERAGE);
  add("preferences", PREFERENCES_COVERAGE);
  add("planner", PLANNER_COVERAGE);
  for (const id of BEHAVIOUR_GAPS) out.push(`behaviour:${id}`);
  return out.sort();
}

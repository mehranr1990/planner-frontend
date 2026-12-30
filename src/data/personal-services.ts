import type { ProjectWorkRepository } from "./project-work-domain";
import type { Weekday } from "@/lib/dates/week";

/*
 * Personal services seam (Phase 1–5 gap closure): notifications, reminders,
 * routines, task files, bills and finance reports / export. Domain shapes
 * mirror only what the contract stores; anything the API does not hold is
 * absent, never guessed. Money stays an exact IRR decimal string.
 */

// ── Notifications ─────────────────────────────────────────────────────────

export type NotificationChannel = "inApp" | "email" | "webPush";
export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = ["inApp", "email", "webPush"];

export interface PlannerNotification {
  id: string;
  revision: number;
  title: string;
  body: string | null;
  /** The occurrence instant the reminder fired for. */
  scheduledAt: string;
  read: boolean;
  reminderId: string;
  /** The reminder's task (deep link), when the reminder is linked to one. */
  taskId: string | null;
}

export type NotificationFilter = "all" | "unread";

export interface NotificationPreferences {
  channels: Record<NotificationChannel, boolean>;
  /** Channels the server can deliver right now; others are read-only. */
  available: NotificationChannel[];
  reactivateOnReopen: boolean;
  /** "HH:MM" or null (no quiet hours). */
  quietStart: string | null;
  quietEnd: string | null;
  /** The server's VAPID public key (base64url) when Web Push is configured, else null. */
  pushPublicKey: string | null;
  /** Per-module switches (null = not served by this server); delivery needs both the module switch and the global channel. */
  modules: ModuleChannels | null;
}

/** Notification sources with their own channel switches (no per-event-type settings). */
export type NotificationModule = "personal" | "projects" | "teams" | "company" | "messaging" | "social";
export const NOTIFICATION_MODULES: readonly NotificationModule[] = ["personal", "projects", "teams", "company", "messaging", "social"];
export type ModuleChannels = Record<NotificationModule, Record<NotificationChannel, boolean>>;

export type NotificationPreferencesPatch = Partial<Omit<NotificationPreferences, "available" | "channels" | "pushPublicKey" | "modules">> & {
  channels?: Partial<Record<NotificationChannel, boolean>>;
  /** Each supplied module carries all three channels; omitted modules keep their values. */
  modules?: Partial<ModuleChannels>;
};

export interface PushDevice {
  id: string;
  revision: number;
  label: string | null;
  /** The push service host only; the endpoint itself is never exposed. */
  host: string;
  createdAt: string;
}

/** A browser PushSubscription as the server stores it (endpoint and keys never come back). */
export interface PushSubscriptionInput {
  endpoint: string;
  keys: { auth: string; p256dh: string };
  label: string | null;
}

export interface NotificationsRepository {
  /** The inbox, newest first (dismissed ones are gone). */
  list(filter: NotificationFilter): Promise<PlannerNotification[]>;
  /** One notification (push click target); a foreign or missing one is not-found. */
  get(id: string): Promise<PlannerNotification>;
  /** Exact unread notifications in the Personal inbox (the badge shows 99+). */
  unreadCount(): Promise<number>;
  setRead(notification: PlannerNotification, read: boolean): Promise<PlannerNotification>;
  dismiss(notification: PlannerNotification): Promise<void>;
  /** Snoozes until the instant; the server re-delivers then. */
  snooze(notification: PlannerNotification, until: string): Promise<void>;
  preferences(): Promise<NotificationPreferences>;
  updatePreferences(patch: NotificationPreferencesPatch): Promise<NotificationPreferences>;
  /** Active browser push subscriptions of this account. */
  pushDevices(): Promise<PushDevice[]>;
  registerPushDevice(input: PushSubscriptionInput): Promise<PushDevice>;
  revokePushDevice(device: PushDevice): Promise<void>;
}

// ── Reminders ─────────────────────────────────────────────────────────────

export type RepeatFrequency = "daily" | "weekly" | "weekdays" | "monthly" | "yearly" | "interval";
export const REPEAT_FREQUENCIES: readonly RepeatFrequency[] = ["daily", "weekly", "weekdays", "monthly", "yearly", "interval"];

/** The contract's schedule rule (reminders and bills): interval 1–365, weekdays 0 = Sunday. */
export interface RepeatRule {
  frequency: RepeatFrequency;
  interval: number;
  /** Only for "weekdays" (at least one). */
  weekdays: Weekday[];
  /** Last day (inclusive) or null. */
  until: string | null;
  count: number | null;
}

export type TaskReminderField = "due" | "start" | "scheduled";

export type ReminderSchedule =
  /** One instant. */
  | { kind: "at"; at: string }
  /** A local day + time in the account zone, optionally repeating. */
  | { kind: "local"; day: string; time: string; repeat: RepeatRule | null }
  /** Relative to a task's date; "scheduled" needs a time, the others an offset only. */
  | { kind: "task"; field: TaskReminderField; offsetMinutes: number; time: string | null };

export type ReminderState = "active" | "paused";

export interface Reminder {
  id: string;
  revision: number;
  title: string;
  body: string | null;
  taskId: string | null;
  schedule: ReminderSchedule;
  channels: NotificationChannel[];
  urgent: boolean;
  state: ReminderState;
  /** Next planned delivery, or null when exhausted / paused. */
  nextAt: string | null;
  exhausted: boolean;
}

export interface ReminderInput {
  title: string;
  body: string | null;
  taskId: string | null;
  schedule: ReminderSchedule;
  channels: NotificationChannel[];
  urgent: boolean;
}

export type DeliveryState = "pending" | "processing" | "retry" | "delivered" | "skipped" | "canceled" | "expired" | "failed" | "ambiguous";

export interface ReminderDelivery {
  id: string;
  channel: NotificationChannel;
  state: DeliveryState;
  /** Sent instant, else the planned one. */
  at: string | null;
  attempts: number;
  /** Server reason code (e.g. QUIET_HOURS), shown as-is. */
  reason: string | null;
}

export interface RemindersRepository {
  /** Active and paused reminders (cancelled ones are deleted), optionally for one task. */
  /** An existing reminder can be given another task, a Project task included. */
  readonly moveTask?: true;
  list(filter?: { taskId?: string }): Promise<Reminder[]>;
  create(input: ReminderInput): Promise<Reminder>;
  update(reminder: Reminder, patch: Partial<ReminderInput>): Promise<Reminder>;
  setPaused(reminder: Reminder, paused: boolean): Promise<Reminder>;
  remove(reminder: Reminder): Promise<void>;
  /** Newest delivery attempts first. */
  deliveries(reminderId: string): Promise<ReminderDelivery[]>;
}

// ── Routines ──────────────────────────────────────────────────────────────

export interface Routine {
  id: string;
  revision: number;
  title: string;
  /** Ordered habits; `archived` marks a habit that is no longer active. */
  habits: { id: string; title: string; archived: boolean }[];
}

export interface RoutineInput {
  title: string;
  habitIds: string[];
}

/** DAILY; WEEKLY = the start date's weekday; WEEKDAYS = the picked days (Sunday = 0). */
export type RoutineScheduleKind = "DAILY" | "WEEKLY" | "WEEKDAYS";

export interface RoutineSchedule {
  kind: RoutineScheduleKind;
  /** ISO days; `endDate` inclusive. */
  startDate: string;
  endDate: string | null;
  weekdays: number[];
  /** Wall-clock "HH:mm" in `timezone` (the account zone when saved). */
  startTime: string;
  expectedMinutes: number | null;
  reminder: boolean;
  timezone: string;
}

export type RoutineOccurrenceState = "PENDING" | "RUNNING" | "COMPLETED" | "SKIPPED" | "DST_GAP";
export type RoutineAction = "START" | "COMPLETE" | "SKIP";

export interface RoutineOccurrence {
  routineId: string;
  /** ISO day. */
  date: string;
  /** Null for a DST_GAP day (the wall time does not exist). */
  scheduledAt: string | null;
  state: RoutineOccurrenceState;
  /** If-Match for execute (a pending day carries the routine's revision). */
  revision: number;
  startedAt: string | null;
  completedAt: string | null;
  /** Progress from the linked habits' actual records for that day. */
  linkedHabits: number;
  completedHabits: number;
  percent: number | null;
}

export interface RoutinesRepository {
  /** Active routines (archived ones are kept by the server, not listed). */
  list(): Promise<Routine[]>;
  create(input: RoutineInput): Promise<Routine>;
  update(routine: Routine, patch: Partial<RoutineInput>): Promise<Routine>;
  /** Archives the routine; habits and their entries stay. */
  remove(routine: Routine): Promise<void>;
  /** The routine's optional schedule (null = unscheduled). */
  schedule(routineId: string): Promise<RoutineSchedule | null>;
  /** Replaces (or clears) the schedule; advances the routine revision. */
  setSchedule(routine: Routine, schedule: RoutineSchedule | null): Promise<Routine>;
  /** Due and executed days in [from, to) (ISO days, ≤ 366 days), oldest first. */
  occurrences(routineId: string, from: string, to: string): Promise<RoutineOccurrence[]>;
  /** START / COMPLETE / SKIP one day; terminal days refuse (conflict). */
  execute(occurrence: RoutineOccurrence, action: RoutineAction): Promise<RoutineOccurrence>;
}

// ── Task files ────────────────────────────────────────────────────────────

export const ATTACHMENT_TYPES = ["text/plain", "application/pdf", "image/png", "image/jpeg"] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];
/** The server's default upload limit (10 MiB). */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export interface TaskAttachment {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  status: "uploading" | "ready" | "rejected";
  attachedAt: string;
}

export interface TaskFilesRepository {
  list(taskId: string): Promise<TaskAttachment[]>;
  /** Uploads the bytes, then attaches the READY file; rejects "invalid" for a type or size the server refuses. */
  upload(taskId: string, file: File): Promise<TaskAttachment>;
  download(fileId: string): Promise<Blob>;
  /** Unlinks the file from the task; the file itself stays. */
  detach(taskId: string, fileId: string): Promise<void>;
  /** Unlinks and deletes the file's bytes. */
  remove(taskId: string, fileId: string): Promise<void>;
  /** On-device adapter only: takes back a `remove` inside its short Undo window (rejects "conflict" once it ended). */
  undoRemove?(taskId: string, fileId: string): Promise<void>;
}

// ── Bills ─────────────────────────────────────────────────────────────────

export interface Bill {
  id: string;
  revision: number;
  name: string;
  kind: "expense" | "income";
  /** Exact decimal string in `currency`. */
  amount: string;
  /** ISO code; the planner writes IRR. */
  currency: string;
  dueDay: string;
  repeat: RepeatRule | null;
  archived: boolean;
  /** First day the current version applies. */
  effectiveFrom: string;
}

export interface BillInput {
  name: string;
  kind: "expense" | "income";
  /** Exact IRR decimal string. */
  amountRial: string;
  dueDay: string;
  repeat: RepeatRule | null;
}

export interface BillOccurrence {
  /** The occurrence key the payment is recorded against. */
  key: string;
  dueDay: string;
  amount: string;
  currency: string;
  state: "unpaid" | "paid" | "reversed";
}

export interface BillVersion {
  effectiveFrom: string;
  current: boolean;
  name: string;
  amount: string;
  currency: string;
  dueDay: string;
  repeat: RepeatRule | null;
  archived: boolean;
}

export interface BillsRepository {
  list(archived: boolean): Promise<Bill[]>;
  create(input: BillInput): Promise<Bill>;
  /** A new version from `effectiveFrom` (the history keeps the old one). */
  update(bill: Bill, patch: Partial<BillInput>, effectiveFrom: string): Promise<Bill>;
  setArchived(bill: Bill, archived: boolean, effectiveFrom: string): Promise<Bill>;
  /** Occurrences due from `from` to `to` (inclusive, at most 366 days). */
  preview(billId: string, from: string, to: string): Promise<BillOccurrence[]>;
  history(billId: string): Promise<BillVersion[]>;
  /** Records the occurrence as paid: an internal ledger posting, never a money transfer. */
  recordPayment(bill: Bill, occurrenceKey: string): Promise<void>;
}

// ── Finance reports / export ──────────────────────────────────────────────

export interface FinanceReportTotals {
  currency: string;
  income: string;
  expense: string;
  fees: string;
  transferIn: string;
  transferOut: string;
  adjustments: string;
  net: string;
}

export interface FinanceReport {
  from: string;
  /** Inclusive last day. */
  to: string;
  postingCount: number;
  /** One row per currency, never converted or summed across currencies. */
  currencies: FinanceReportTotals[];
}

export type FinanceExportFormat = "csv" | "json";

export interface DownloadFile {
  blob: Blob;
  filename: string;
}

export interface FinanceReportsRepository {
  /** Totals from `from` to `to` (inclusive days, at most 366). */
  report(from: string, to: string): Promise<FinanceReport>;
  /** Finance transactions only (not an account export). */
  exportFile(from: string, to: string, format: FinanceExportFormat): Promise<DownloadFile>;
}

// ── Working hours & capacity ──────────────────────────────────────────────

/** "HH:mm" wall-clock interval in the account zone; several per day model breaks. */
export interface WorkingInterval {
  start: string;
  end: string;
}

export interface WorkingHours {
  /** Seven arrays, Sunday = 0; an empty array is a nonworking day. */
  intervalsByWeekday: WorkingInterval[][];
  /** Explicit date overrides (ISO day → intervals; empty = off that day). */
  exceptions: { date: string; intervals: WorkingInterval[] }[];
}

export interface WorkingHoursState {
  /** Null = not configured (capacity stays unknown). */
  workingHours: WorkingHours | null;
  revision: number;
  timezone: string;
  /** Account week start (Sunday = 0). */
  firstDayOfWeek: number;
}

export type ScheduleCapacityState = "CONFIGURED" | "UNKNOWN" | "DST_GAP";

export interface CapacityDay {
  date: string;
  state: ScheduleCapacityState;
  /** Null when unknown — never invented. */
  availableMinutes: number | null;
  busyMinutes: number;
  reservedMinutes: number | null;
  remainingMinutes: number | null;
  overbookedMinutes: number | null;
}

export interface ScheduleCapacity {
  state: ScheduleCapacityState;
  days: CapacityDay[];
  availableMinutes: number | null;
  reservedMinutes: number | null;
  remainingMinutes: number | null;
  overbookedMinutes: number | null;
}

export interface WorkingHoursRepository {
  get(): Promise<WorkingHoursState>;
  /**
   * Read-modify-write of the whole configuration (exceptions included):
   * `apply` gets the latest saved hours and returns the next ones (null clears).
   * A stale write re-reads and re-applies, so untouched entries are kept.
   */
  update(apply: (current: WorkingHours | null) => WorkingHours | null): Promise<WorkingHoursState>;
  /**
   * Advisory occupancy (calendar events ∪ time blocks ∩ availability) for one
   * day or one account week. Null = not served (mock mode keeps the local
   * work-hours model).
   */
  capacity(query: { date: string } | { weekStartDate: string }): Promise<ScheduleCapacity | null>;
}

// ── Invitation notifications (recipient feed, B1–B4) ─────────────────────

/** The six offer kinds the feed serves (API PROJECT … SOCIAL_GROUP). */
export type InvitationFeedKind = "project" | "team" | "company" | "conversation" | "meeting" | "socialGroup";
export const INVITATION_FEED_KINDS: readonly InvitationFeedKind[] = ["project", "team", "company", "conversation", "meeting", "socialGroup"];

/**
 * A current, authorized pending offer addressed to me, as the notification
 * feed serves it (it honors my IN_APP preference; the modules' ordinary
 * pending lists do not). Reading it never accepts it.
 */
export interface InvitationNotice {
  /** The offer id the module's own accept / decline uses. */
  id: string;
  kind: InvitationFeedKind;
  /** Project / team / company / conversation / meeting / social group id. */
  targetId: string;
  targetName: string;
  inviterName: string | null;
  /** The offered role as the server names it (null = none given). */
  role: string | null;
  createdAt: string;
  readAt: string | null;
  revision: number;
  expiresAt: string;
}

export interface InvitationFeedPage {
  items: InvitationNotice[];
  /** Opaque cursor for the next page (bound to me and this kind), or null. */
  next: string | null;
}

export interface InvitationFeedRepository {
  /** Authoritative total, independent of which pages have been loaded. Absent on older/demo sources. */
  unreadCount?(): Promise<number>;
  /** One page of one kind's feed (newest server order). */
  list(kind: InvitationFeedKind, after?: string | null): Promise<InvitationFeedPage>;
  /** Recipient-only read mark; does not answer the offer or change its revision. */
  markRead(kind: InvitationFeedKind, id: string): Promise<{ readAt: string }>;
}

// ── Seven-day recovery (FND-1) ───────────────────────────────────────────

/** What the server lists as recoverable by me (kinds mirror GET /me/recoverable-items). */
export type RecoverableKind = "PROJECT" | "TEAM" | "COMPANY" | "SOCIAL_GROUP" | "SOCIAL_ACTIVITY" | "CONVERSATION" | "MEETING";

export interface RecoverableItem {
  kind: RecoverableKind;
  /** The id the kind's own lifecycle / restore operations take. */
  id: string;
  /** Null when the owning module cannot name it any more. */
  title: string | null;
  state: "CLOSING_GRACE" | "OWNER_EXIT_FROZEN" | "DELETED";
  /** ISO instant the recovery window ends (the server's, never computed here). */
  recoveryDeadline: string;
  revision: number;
}

export interface DeletionStatus {
  state: string;
  recoveryDeadline: string | null;
  jobState: string | null;
}

/** Why a recovery was refused, in the words the UI needs (never the server's text). */
export class RecoveryError extends Error {
  constructor(readonly code: "password" | "forbidden" | "ended" | "changed") {
    super(code);
    this.name = "RecoveryError";
  }
}

export interface RecoveryRepository {
  /** The durable, custodian-scoped directory (all pages). Never browser storage. */
  list(): Promise<RecoverableItem[]>;
  /** The custodian's lifecycle state of a just-deleted Project / Team / Company (deadline for the "recoverable until" notice). */
  status(kind: "PROJECT" | "TEAM" | "COMPANY", id: string): Promise<DeletionStatus>;
  /**
   * Password recovery of a deleted workspace (job → one-use proof → recover, each with the live
   * revision / generation) or, for an Activity, restore. Rejects with RecoveryError.
   */
  recover(item: Pick<RecoverableItem, "kind" | "id">, password: string): Promise<void>;
}

// ── Central notification center (FND-2) ──────────────────────────────────

export type CenterSourceKind = "PERSONAL" | "PROJECT" | "TEAM" | "COMPANY" | "SOCIAL" | "MEETING" | "CONVERSATION" | "PLATFORM";
export const CENTER_SOURCE_KINDS: readonly CenterSourceKind[] = ["PERSONAL", "PROJECT", "TEAM", "COMPANY", "SOCIAL", "MEETING", "CONVERSATION", "PLATFORM"];

/** One row of GET /me/notification-center (a notification, or a pending invitation), as the server de-duplicated and ordered it. */
export interface CenterNotification {
  /** `${resourceType}:${id}`, unique inside the center. */
  key: string;
  id: string;
  resourceKind: string;
  resourceType: string;
  sourceKind: CenterSourceKind;
  /** The source's own context (a Company scope id, a conversation id, …). */
  contextId: string;
  /** The Project / Team / Company space id when the source has one. */
  spaceId: string | null;
  sourceName: string | null;
  title: string | null;
  revision: number | null;
  /** The server's state word (READ / UNREAD / PENDING / …). */
  state: string;
  unread: boolean;
  actionRequired: boolean;
  at: string | null;
  communication: { conversationId: string; messageId: string | null } | null;
}

export interface CenterQuery {
  unread?: boolean;
  sourceKind?: CenterSourceKind;
}

export interface NotificationCenterPage {
  items: CenterNotification[];
  next: string | null;
  /** Unread notifications + pending invitations in the served window. A LOWER BOUND whenever `truncated`. */
  unreadCount: number;
  /** The server's window is bounded; more exists than was aggregated. Never present `unreadCount` as a global total then. */
  truncated: boolean;
}

export interface NotificationCenterRepository {
  list(query: CenterQuery, cursor?: string | null): Promise<NotificationCenterPage>;
  /** True when this item's source has an existing read operation. */
  canMarkRead(item: CenterNotification): boolean;
  /** Calls the source's own read operation (no-op when there is none). */
  markRead(item: CenterNotification): Promise<void>;
}

/** A workspace notice of one Team (assignments, manual reminders, time off), as the Team serves it to its recipient. */
export type TeamNoticeKind = "assignment" | "assignment-reminder" | "checkin-reminder" | "time-off-decided";

export interface TeamNotice {
  id: string;
  kind: TeamNoticeKind;
  /** The assignment / check-in period / time-off request the notice is about. */
  subjectId: string;
  createdAt: string;
  read: boolean;
}

export interface TeamNoticesRepository {
  list(teamId: string): Promise<TeamNotice[]>;
  read(teamId: string, noticeId: string): Promise<TeamNotice>;
}

// ── Project guest access (FND-3) ─────────────────────────────────────────

export interface GuestOffer {
  id: string;
  spaceId: string;
  target: { kind: "PROJECT" | "TASK" | "GOAL"; id: string };
  capabilities: string[];
  state: "PENDING" | "ACCEPTED" | "DECLINED" | "REVOKED" | "EXPIRED";
  revision: number;
  /** When the OFFER lapses unanswered. */
  expiresAt: string;
  /** When the GRANT ends once accepted. */
  grantExpiresAt: string;
  grantId: string | null;
}

/** A persisted offer as the issuer lists it: the recipient is a display name only (never an address or proof). */
export interface GuestOfferItem extends GuestOffer {
  recipientName: string | null;
  createdAt: string;
}

export interface GuestGrantItem {
  id: string;
  target: { kind: "PROJECT" | "TASK" | "GOAL"; id: string };
  capabilities: string[];
  /** When the granted access ends. */
  expiresAt: string;
  revokedAt: string | null;
  revision: number;
  /** The server's reading of the grant now: revoked and expired grants no longer give access. */
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
  recipientName: string | null;
}

export interface GuestAccessList {
  offers: GuestOfferItem[];
  grants: GuestGrantItem[];
  /** More rows exist than the server lists. */
  truncated: boolean;
}

/** Why an e-mail address could not receive an offer; only an authorised issuer is ever told. */
export type GuestRecipientReason = "RECIPIENT_NOT_REGISTERED" | "RECIPIENT_NOT_VERIFIED" | "RECIPIENT_NOT_ELIGIBLE";

export type GuestCapability = "read" | "comment" | "update" | "complete" | "file.read";

export interface GuestInviteInput {
  email: string;
  target: { kind: "PROJECT" | "TASK"; id: string };
  capabilities: readonly GuestCapability[];
  grantExpiresAt: string;
}

export interface GuestAccessRepository {
  /** `proof` is the one-time secret of the link the sender hands over; it is never stored. */
  invite(projectId: string, input: GuestInviteInput): Promise<{ offer: GuestOffer; proof: string | null }>;
  /** Persistent offers and grants of the Project (the server's list, not this session's). */
  list(projectId: string): Promise<GuestAccessList>;
  read(projectId: string, offerId: string): Promise<GuestOffer>;
  revokeOffer(projectId: string, offerId: string): Promise<GuestOffer>;
  /** `revision` is the grant's listed revision. */
  revokeGrant(projectId: string, grantId: string, revision: number): Promise<void>;
  /** A guest's own exit from the Project. */
  leave(projectId: string): Promise<void>;
  preview(proof: string): Promise<{ contextLabel: string; expiresAt: string }>;
  accept(offerId: string, proof: string, revision: number): Promise<{ projectId: string | null; /** Set when the grant is for one task (a task-only guest has no Project directory entry). */ taskId: string | null }>;
  decline(offerId: string, proof: string, revision: number): Promise<void>;
}

// ── Server figures: workload, capacity, analytics (FND-7) ────────────────

/** A null is "the server does not know" (never zero). A whole section null = not served to this person. */
export interface TeamWorkloadMember {
  accessId: string;
  name: string;
  capacityMinutes: number | null;
  allocatedMinutes: number;
  overbookedMinutes: number | null;
  estimatedMinutes: number;
  unknownEstimates: number;
  unknownCapacityDays: number;
}

export interface TeamCapacityDay {
  id: string;
  accessId: string;
  generation: number;
  memberName: string;
  date: string;
  availableMinutes: number | null;
  revision: number;
}

export interface TeamFigures {
  window: { from: string; to: string };
  workload: TeamWorkloadMember[] | null;
  portfolio: { taskCount: number; statusCounts: Record<string, number>; estimatedMinutes: number; unknownEstimates: number; overdueTaskCount: number; completedInWindow: number } | null;
  availability: { availableMinutes: number; unknownDays: number; timeOffMinutes: number; netAvailableMinutes: number; reservedMinutes: number; actualMinutes: number; bookedBasisPoints: number | null; missingEstimates: number; hiddenProjectWork: string } | null;
  forecast: { advisory: boolean; periods: number; overallocatedMinutes: number; unknownEstimates: number } | null;
  crossTeam: { distinctTasks: number; knownEstimatedMinutes: number; unknownEstimates: number; capacityMinutes: number | null; recordedMinutes: number } | null;
  readiness: { ready: number; blocked: number } | null;
  capacity: TeamCapacityDay[] | null;
  /** Members with their current generation (needed to address a capacity day); from the server rows. */
  members: { accessId: string; generation: number; name: string }[];
}

export interface ProjectFigures {
  /** Instant the server computed the figures (null when neither view is served). */
  asOf: string | null;
  report: { taskCount: number; statusCounts: Record<string, number>; completedInWindow: number; overdueTaskCount: number; estimatedMinutes: number; unknownEstimates: number; recordedSeconds: number; openRiskCount: number; openIssueCount: number } | null;
  analytics: {
    completedTasks: number;
    overdueTasks: number;
    onTimePercent: number | null;
    completedWithDueDate: number;
    completedOnTime: number;
    cycleMedianSeconds: number | null;
    knownCycleTasks: number;
    unknownCycleTasks: number;
    weeklyThroughput: { fromAt: string; completedTasks: number }[];
    assigneeCount: number;
    /** Per member (access id), counts of the tasks currently assigned to them. */
    assignees: { accessId: string; taskCount: number; completedTasks: number; overdueTasks: number }[];
  } | null;
}

export interface ServerFiguresRepository {
  team(teamId: string, range: { from: string; to: string }): Promise<TeamFigures>;
  /** One member's day: minutes 0–1440, or null for "unknown". Lead authority is the server's. */
  setCapacity(teamId: string, input: { accessId: string; generation: number; date: string; availableMinutes: number | null }): Promise<void>;
  project(projectId: string, range: { fromAt: string; toAt: string }): Promise<ProjectFigures>;
}

// ── Project goals (FND-6) ────────────────────────────────────────────────

export type ProjectGoalStatus = "PLANNED" | "ACTIVE" | "PAUSED" | "COMPLETED" | "ABANDONED";

export interface ProjectGoal {
  id: string;
  title: string;
  horizon: "SHORT_TERM" | "LONG_TERM";
  description: string | null;
  status: ProjectGoalStatus;
  /** The server's manual progress, 0–100. */
  progress: number;
  milestoneId: string | null;
}

export interface ProjectGoalsRepository {
  list(projectId: string): Promise<ProjectGoal[]>;
  create(projectId: string, input: { title: string; horizon: "SHORT_TERM" | "LONG_TERM"; description: string; milestoneId: string | null }): Promise<ProjectGoal>;
  update(projectId: string, goalId: string, patch: { title?: string; status?: ProjectGoalStatus; progress?: number }): Promise<ProjectGoal>;
  setMilestone(projectId: string, goalId: string, milestoneId: string | null): Promise<void>;
}

export interface PersonalServiceRepositories {
  projectWork: ProjectWorkRepository;
  projectGoals: ProjectGoalsRepository;
  figures: ServerFiguresRepository;
  guestAccess: GuestAccessRepository;
  teamNotices: TeamNoticesRepository;
  notificationCenter: NotificationCenterRepository;
  recovery: RecoveryRepository;
  workingHours: WorkingHoursRepository;
  notifications: NotificationsRepository;
  invitationFeed: InvitationFeedRepository;
  reminders: RemindersRepository;
  routines: RoutinesRepository;
  taskFiles: TaskFilesRepository;
  bills: BillsRepository;
  financeReports: FinanceReportsRepository;
}

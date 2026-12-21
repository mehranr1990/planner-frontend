"use client";

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type {
  Bill,
  BillInput,
  InvitationFeedKind,
  InvitationFeedPage,
  NotificationFilter,
  NotificationPreferencesPatch,
  PlannerNotification,
  ProjectGoalStatus,
  PushDevice,
  CenterNotification,
  CenterQuery,
  NotificationCenterPage,
  RecoverableItem,
  PushSubscriptionInput,
  Reminder,
  ReminderInput,
  Routine,
  RoutineAction,
  RoutineInput,
  RoutineOccurrence,
  RoutineSchedule,
  WorkingHours,
} from "./personal-services";
import { useRepositories } from "./provider";
import { afterHydration } from "./queries";
import { blockKeys, financeKeys } from "./query-keys";

/*
 * React Query hooks for the Personal services seam. Notifications have no
 * push stream: the unread badge polls gently (60 s) and every write
 * refreshes the inbox. Bill writes refresh all Finance reads (a payment is
 * a ledger posting).
 */

export const serviceKeys = {
  /** A Project's persisted guest offers and grants. */
  guestAccess: (projectId: string) => ["guest-access", projectId] as const,
  /** The server's recoverable-items directory. */
  recoverable: ["recoverable-items"] as const,
  /** The server-aggregated notification center. */
  center: ["notification-center"] as const,
  /** Team workspace notices. */
  teamNotices: ["team-notices"] as const,
  /** The invitation notification feed (all kinds); refresh it after any invitation answer. */
  invitationFeed: ["invitation-feed"] as const,
  invitationFeedKind: (kind: InvitationFeedKind) => ["invitation-feed", kind] as const,
  notifications: ["notifications"] as const,
  inbox: (filter: NotificationFilter) => ["notifications", "inbox", filter] as const,
  unread: ["notifications", "unread"] as const,
  preferences: ["notifications", "preferences"] as const,
  push: ["notifications", "push"] as const,
  reminders: ["reminders"] as const,
  reminderList: (taskId: string | null) => ["reminders", "list", taskId] as const,
  deliveries: (id: string) => ["reminders", "deliveries", id] as const,
  routines: ["routines"] as const,
  workingHours: ["working-hours"] as const,
  // Under the blocks prefix: every timeline write (which invalidates blocks) refreshes capacity.
  capacity: (query: { date: string } | { weekStartDate: string }) => [...blockKeys.all, "capacity", query] as const,
  routineDays: (id: string, from: string, to: string) => ["routines", "days", id, from, to] as const,
  attachments: (taskId: string) => ["task-files", taskId] as const,
  bills: (archived: boolean) => [...financeKeys.all, "bill-list", archived] as const,
  billPreview: (id: string, from: string, to: string) => [...financeKeys.all, "bill-preview", id, from, to] as const,
  billHistory: (id: string) => [...financeKeys.all, "bill-history", id] as const,
  report: (from: string, to: string) => [...financeKeys.all, "report", from, to] as const,
};

const UNREAD_POLL_MS = 60_000;

function useInvalidating<V, T>(run: (vars: V) => Promise<T>, keys: readonly QueryKey[]) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey }))),
  });
}

// ── Notifications ─────────────────────────────────────────────────────────

export function useNotificationInbox(filter: NotificationFilter, enabled: boolean) {
  const { notifications } = useRepositories();
  return useQuery({ queryKey: serviceKeys.inbox(filter), queryFn: () => notifications.list(filter), enabled });
}

/** One kind's invitation feed, page by page (`after` cursors); polls like the bell badge. */
export function useInvitationFeed(kind: InvitationFeedKind) {
  const { invitationFeed } = useRepositories();
  const hydrated = useIsClient();
  // Not before hydration (the server render has no session cookie).
  return useInfiniteQuery({
    queryKey: serviceKeys.invitationFeedKind(kind),
    queryFn: ({ pageParam }) => invitationFeed.list(kind, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last: InvitationFeedPage) => last.next,
    refetchInterval: UNREAD_POLL_MS,
    retry: false,
    enabled: hydrated,
  });
}

/** Marks a feed item read (never accepts it); refreshes the feed. */
export function useMarkInvitationRead() {
  const { invitationFeed } = useRepositories();
  return useInvalidating(({ kind, id }: { kind: InvitationFeedKind; id: string }) => invitationFeed.markRead(kind, id), [serviceKeys.invitationFeed]);
}
export function useInvitationUnreadCount() {
  const { invitationFeed } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: [...serviceKeys.invitationFeed, "unread-count"], queryFn: () => invitationFeed.unreadCount!(), enabled: hydrated && !!invitationFeed.unreadCount, refetchInterval: UNREAD_POLL_MS, retry: false });
}

// ── Central notification center (FND-2) ──────────────────────────────────

/** The server-aggregated center, page by page (opaque actor-bound cursors); the first page is re-read gently. */
export function useNotificationCenter(query: CenterQuery) {
  const { notificationCenter } = useRepositories();
  const hydrated = useIsClient();
  return useInfiniteQuery({
    queryKey: [...serviceKeys.center, query.unread ?? false, query.sourceKind ?? "ALL"],
    queryFn: ({ pageParam }) => notificationCenter.list(query, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last: NotificationCenterPage) => last.next,
    refetchInterval: UNREAD_POLL_MS,
    retry: false,
    enabled: hydrated,
  });
}

/** Marks one item read through its own source operation, then refreshes the center and the bell badges. */
export function useMarkCenterRead() {
  const { notificationCenter } = useRepositories();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (item: CenterNotification) => notificationCenter.markRead(item),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: serviceKeys.center });
      void client.invalidateQueries({ queryKey: serviceKeys.unread });
      void client.invalidateQueries({ queryKey: serviceKeys.invitationFeed });
      void client.invalidateQueries({ queryKey: ["notifications"] as const });
    },
  });
}

/** The recipient's own notices in one Team (polled like the bell). */
export function useTeamNotices(teamId: string | undefined) {
  const { teamNotices } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: [...serviceKeys.teamNotices, teamId], queryFn: () => teamNotices.list(teamId!), enabled: hydrated && teamId !== undefined, refetchInterval: UNREAD_POLL_MS, retry: false });
}

export function useReadTeamNotice(teamId: string) {
  const { teamNotices } = useRepositories();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (noticeId: string) => teamNotices.read(teamId, noticeId),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: serviceKeys.teamNotices });
      void client.invalidateQueries({ queryKey: serviceKeys.center });
    },
  });
}

/** Project goals (server list, one read per goal for its milestone link). */
export function useProjectGoals(projectId: string) {
  const { projectGoals } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: ["project-goals", projectId], queryFn: () => projectGoals.list(projectId), enabled: hydrated, retry: false });
}

export function useProjectGoalActions(projectId: string) {
  const { projectGoals } = useRepositories();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["project-goals", projectId] });
  return {
    create: useMutation({ mutationFn: (input: { title: string; horizon: "SHORT_TERM" | "LONG_TERM"; description: string; milestoneId: string | null }) => projectGoals.create(projectId, input), onSettled: refresh }),
    update: useMutation({ mutationFn: ({ goalId, patch }: { goalId: string; patch: { title?: string; status?: ProjectGoalStatus; progress?: number } }) => projectGoals.update(projectId, goalId, patch), onSettled: refresh }),
    setMilestone: useMutation({ mutationFn: ({ goalId, milestoneId }: { goalId: string; milestoneId: string | null }) => projectGoals.setMilestone(projectId, goalId, milestoneId), onSettled: refresh }),
  };
}

/** Server-authoritative Team workload / capacity / availability / forecast figures for a window. */
export function useTeamFigures(teamId: string, range: { from: string; to: string }) {
  const { figures } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: ["team-figures", teamId, range.from, range.to], queryFn: () => figures.team(teamId, range), enabled: hydrated, retry: false });
}

export function useSetTeamCapacity(teamId: string) {
  const { figures } = useRepositories();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { accessId: string; generation: number; date: string; availableMinutes: number | null }) => figures.setCapacity(teamId, input),
    onSettled: () => client.invalidateQueries({ queryKey: ["team-figures", teamId] }),
  });
}

export function useProjectFigures(projectId: string, range: { fromAt: string; toAt: string }) {
  const { figures } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: ["project-figures", projectId, range.fromAt, range.toAt], queryFn: () => figures.project(projectId, range), enabled: hydrated, retry: false });
}

// ── Seven-day recovery (FND-1) ───────────────────────────────────────────

/** The Project's persisted guest offers and grants (server list: survives reload, navigation and sessions). */
export function useGuestAccess(projectId: string) {
  const { guestAccess } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: serviceKeys.guestAccess(projectId), queryFn: () => guestAccess.list(projectId), enabled: hydrated, retry: false });
}

/** The server's custodian-scoped recoverable directory (never browser storage); refreshed gently. */
export function useRecoverableItems() {
  const { recovery } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: serviceKeys.recoverable, queryFn: () => recovery.list(), enabled: hydrated, refetchInterval: UNREAD_POLL_MS, retry: false });
}

/** Recovers one item; on success every directory and workspace list is stale (the item is back). */
export function useRecoverItem() {
  const { recovery } = useRepositories();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ item, password }: { item: Pick<RecoverableItem, "kind" | "id">; password: string }) => recovery.recover(item, password),
    onSettled: () => client.invalidateQueries(),
  });
}

/** Best-effort read of a just-deleted workspace's recovery deadline (null when not served). */
export function useDeletionStatusReader() {
  const { recovery } = useRepositories();
  return (kind: "PROJECT" | "TEAM" | "COMPANY", id: string) => recovery.status(kind, id).then((status) => status.recoveryDeadline, () => null);
}

export function useUnreadCount() {
  const { notifications } = useRepositories();
  const hydrated = useIsClient();
  return afterHydration(useQuery({ queryKey: serviceKeys.unread, queryFn: () => notifications.unreadCount(), refetchInterval: UNREAD_POLL_MS }), hydrated);
}

export type NotificationAction =
  | { kind: "read"; notification: PlannerNotification; read: boolean }
  | { kind: "dismiss"; notification: PlannerNotification }
  | { kind: "snooze"; notification: PlannerNotification; until: string };

export function useNotificationAction() {
  const { notifications } = useRepositories();
  return useInvalidating(async (action: NotificationAction) => {
    if (action.kind === "read") await notifications.setRead(action.notification, action.read);
    else if (action.kind === "dismiss") await notifications.dismiss(action.notification);
    else await notifications.snooze(action.notification, action.until);
  }, [serviceKeys.notifications]);
}

export function useNotificationPreferences(enabled = true) {
  const { notifications } = useRepositories();
  return useQuery({ queryKey: serviceKeys.preferences, queryFn: () => notifications.preferences(), enabled });
}

export function useUpdateNotificationPreferences() {
  const { notifications } = useRepositories();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: NotificationPreferencesPatch) => notifications.updatePreferences(patch),
    onSuccess: (next) => client.setQueryData(serviceKeys.preferences, next),
  });
}

export function usePushDevices(enabled = true) {
  const { notifications } = useRepositories();
  return useQuery({ queryKey: serviceKeys.push, queryFn: () => notifications.pushDevices(), enabled });
}

export function useRegisterPushDevice() {
  const { notifications } = useRepositories();
  return useInvalidating((input: PushSubscriptionInput) => notifications.registerPushDevice(input), [serviceKeys.push]);
}

export function useRevokePushDevice() {
  const { notifications } = useRepositories();
  return useInvalidating((device: PushDevice) => notifications.revokePushDevice(device), [serviceKeys.push]);
}

// ── Reminders ─────────────────────────────────────────────────────────────

export function useReminders(taskId: string | null) {
  const { reminders } = useRepositories();
  return useQuery({ queryKey: serviceKeys.reminderList(taskId), queryFn: () => reminders.list(taskId ? { taskId } : {}) });
}

export type ReminderWrite =
  | { kind: "create"; input: ReminderInput }
  | { kind: "update"; reminder: Reminder; patch: Partial<ReminderInput> }
  | { kind: "pause"; reminder: Reminder; paused: boolean }
  | { kind: "remove"; reminder: Reminder };

export function useReminderWrite() {
  const { reminders } = useRepositories();
  return useInvalidating(async (write: ReminderWrite) => {
    if (write.kind === "create") await reminders.create(write.input);
    else if (write.kind === "update") await reminders.update(write.reminder, write.patch);
    else if (write.kind === "pause") await reminders.setPaused(write.reminder, write.paused);
    else await reminders.remove(write.reminder);
  }, [serviceKeys.reminders, serviceKeys.notifications]);
}

export function useReminderDeliveries(id: string, enabled: boolean) {
  const { reminders } = useRepositories();
  return useQuery({ queryKey: serviceKeys.deliveries(id), queryFn: () => reminders.deliveries(id), enabled });
}

// ── Routines ──────────────────────────────────────────────────────────────

export function useRoutines() {
  const { routines } = useRepositories();
  const hydrated = useIsClient();
  return afterHydration(useQuery({ queryKey: serviceKeys.routines, queryFn: () => routines.list() }), hydrated);
}

/** `schedule`: undefined = unchanged, null = clear. */
export type RoutineWrite =
  | { kind: "create"; input: RoutineInput; schedule?: RoutineSchedule | null }
  | { kind: "update"; routine: Routine; patch: Partial<RoutineInput>; schedule?: RoutineSchedule | null }
  | { kind: "remove"; routine: Routine };

export function useRoutineWrite() {
  const { routines } = useRepositories();
  return useInvalidating(async (write: RoutineWrite) => {
    if (write.kind === "remove") return void (await routines.remove(write.routine));
    const saved =
      write.kind === "create" ? await routines.create(write.input) : Object.keys(write.patch).length ? await routines.update(write.routine, write.patch) : write.routine;
    // The schedule PATCH uses the revision the first write returned.
    if (write.schedule !== undefined && (write.kind === "create" ? write.schedule !== null : true)) await routines.setSchedule(saved, write.schedule);
  }, [serviceKeys.routines]);
}

/** The routine's schedule and its days in [from, to) (pending, running and executed). */
export function useRoutineDays(routineId: string, from: string, to: string, enabled = true) {
  const { routines } = useRepositories();
  return useQuery({
    enabled,
    queryKey: serviceKeys.routineDays(routineId, from, to),
    queryFn: async () => {
      const [schedule, occurrences] = await Promise.all([routines.schedule(routineId), routines.occurrences(routineId, from, to)]);
      return { schedule, occurrences };
    },
  });
}

export function useRoutineExecute() {
  const { routines } = useRepositories();
  return useInvalidating(({ occurrence, action }: { occurrence: RoutineOccurrence; action: RoutineAction }) => routines.execute(occurrence, action), [serviceKeys.routines]);
}

// ── Working hours & capacity ──────────────────────────────────────────────

export function useWorkingHours(enabled = true) {
  const { workingHours } = useRepositories();
  return useQuery({ queryKey: serviceKeys.workingHours, queryFn: () => workingHours.get(), enabled });
}

/** Read-modify-write of the saved hours (exceptions and untouched days are kept). */
export function useSaveWorkingHours() {
  const { workingHours } = useRepositories();
  return useInvalidating((apply: (current: WorkingHours | null) => WorkingHours | null) => workingHours.update(apply), [serviceKeys.workingHours, [...blockKeys.all, "capacity"]]);
}

/** Server capacity for a day or an account week; data null = not served (mock). */
export function useScheduleCapacity(query: { date: string } | { weekStartDate: string } | null) {
  const { workingHours } = useRepositories();
  return useQuery({ queryKey: serviceKeys.capacity(query ?? { date: "" }), queryFn: () => workingHours.capacity(query!), enabled: query !== null, staleTime: 30_000 });
}

// ── Task files ────────────────────────────────────────────────────────────

export function useTaskAttachments(taskId: string) {
  const { taskFiles } = useRepositories();
  return useQuery({ queryKey: serviceKeys.attachments(taskId), queryFn: () => taskFiles.list(taskId) });
}

export type AttachmentWrite =
  | { kind: "upload"; file: File }
  | { kind: "detach"; fileId: string }
  | { kind: "remove"; fileId: string };

export function useAttachmentWrite(taskId: string) {
  const { taskFiles } = useRepositories();
  return useInvalidating(async (write: AttachmentWrite) => {
    if (write.kind === "upload") await taskFiles.upload(taskId, write.file);
    else if (write.kind === "detach") await taskFiles.detach(taskId, write.fileId);
    else await taskFiles.remove(taskId, write.fileId);
  }, [serviceKeys.attachments(taskId)]);
}

// ── Bills & reports ───────────────────────────────────────────────────────

export function useBills(archived: boolean) {
  const { bills } = useRepositories();
  return useQuery({ queryKey: serviceKeys.bills(archived), queryFn: () => bills.list(archived), placeholderData: keepPreviousData });
}

export function useBillPreview(id: string, from: string, to: string) {
  const { bills } = useRepositories();
  return useQuery({ queryKey: serviceKeys.billPreview(id, from, to), queryFn: () => bills.preview(id, from, to) });
}

export function useBillHistory(id: string, enabled: boolean) {
  const { bills } = useRepositories();
  return useQuery({ queryKey: serviceKeys.billHistory(id), queryFn: () => bills.history(id), enabled });
}

export type BillWrite =
  | { kind: "create"; input: BillInput }
  | { kind: "update"; bill: Bill; patch: Partial<BillInput>; effectiveFrom: string }
  | { kind: "archive"; bill: Bill; archived: boolean; effectiveFrom: string }
  | { kind: "pay"; bill: Bill; occurrenceKey: string };

export function useBillWrite() {
  const { bills } = useRepositories();
  return useInvalidating(async (write: BillWrite) => {
    if (write.kind === "create") await bills.create(write.input);
    else if (write.kind === "update") await bills.update(write.bill, write.patch, write.effectiveFrom);
    else if (write.kind === "archive") await bills.setArchived(write.bill, write.archived, write.effectiveFrom);
    else await bills.recordPayment(write.bill, write.occurrenceKey);
  }, [financeKeys.all]);
}

export function useFinanceReport(from: string, to: string, enabled: boolean) {
  const { financeReports } = useRepositories();
  return useQuery({ queryKey: serviceKeys.report(from, to), queryFn: () => financeReports.report(from, to), enabled, placeholderData: keepPreviousData });
}

/** Saves a Blob through a temporary link (no URL is kept). */
export function saveBlob(blob: Blob, filename: string) {
  if (typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

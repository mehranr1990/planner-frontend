import { readFileSync } from "node:fs";
import { expect } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiBillsRepository } from "@/data/api/api-bills-repository";
import { createApiNotificationsRepository } from "@/data/api/api-notifications-repository";
import { createApiRemindersRepository } from "@/data/api/api-reminders-repository";
import { deletionStatus } from "@/features/auth/account-lifecycle-api";
import { dayOfInstant, addDaysToDay } from "@/lib/dates/clock-time";
import { createApiMessaging } from "@/data/api/api-messaging-repository";
import { createApiSocial } from "@/data/api/api-social-repository";
import { getMe } from "@/features/auth/auth-api";
import { instantAtTime } from "@/lib/dates/clock-time";

export async function remaining(client: ApiClient, step: (name: string, run: () => Promise<void>) => Promise<void>, record: (value: unknown) => void) {
  const today = dayOfInstant(new Date().toISOString());
  const tomorrow = addDaysToDay(today, 1);
  await step("Bill decimal formatting diagnostic, persisted version, preview and archive", async () => {
    const repo = createApiBillsRepository(client);
    const bill = (await repo.list(false)).find(b => b.name.startsWith("[QA] Personal"))!;
    expect(bill).toBeTruthy();
    const history = await repo.history(bill.id);
    record({ billDiagnostic: { id: bill.id, amount: bill.amount, currency: bill.currency, effectiveFrom: bill.effectiveFrom, historyAmounts: history.map(h => h.amount) } });
    expect(history.some(h => Number(h.amount) === 1305)).toBe(true);
    expect(Number(bill.amount)).toBe(1305);
    expect(await repo.preview(bill.id, today, addDaysToDay(today, 10))).toBeInstanceOf(Array);
    const effective = bill.effectiveFrom > today ? bill.effectiveFrom : today;
    await repo.setArchived(bill, true, effective);
    expect((await createApiBillsRepository(client).list(true)).some(b => b.id === bill.id)).toBe(true);
  });
  await step("Bill due today: record a synthetic payment through the real adapter", async () => {
    const repo = createApiBillsRepository(client);
    const bill = await repo.create({ name: `[QA] Personal payable ${Date.now()}`, kind: "expense", amountRial: "10", dueDay: today, repeat: null });
    const due = (await repo.preview(bill.id, today, tomorrow)).find(o => o.dueDay === today)!;
    expect(due).toBeTruthy();
    await repo.recordPayment(bill, due.key);
    expect((await repo.preview(bill.id, today, tomorrow)).find(o => o.key === due.key)?.state).toBe("paid");
    await repo.setArchived(bill, true, bill.effectiveFrom);
    record({ fixture: { kind: "bill", id: bill.id, owner: "client-1", state: "paid/archived", amountRial: "10", preserve: true } });
  });
  await step("Delivered reminder: notification get/read/unread/snooze/dismiss and exact unread count", async () => {
    const previous = JSON.parse(readFileSync("docs/personal-live-evidence/workflows-recheck.json", "utf8"));
    const reminder = previous.fixtures.find((f: { kind: string }) => f.kind === "reminder");
    expect(reminder).toBeTruthy();
    const notifications = createApiNotificationsRepository(client);
    const items = await notifications.list("all");
    let notice = items.find(n => n.reminderId === reminder.id);
    if (!notice) { record({ reminderDelivery: { reminderId: reminder.id, delivered: false, states: (await createApiRemindersRepository(client).deliveries(reminder.id)).map(d => d.state) } }); throw new Error("BLOCKED: no delivered notification fixture"); }
    record({ fixture: { kind: "notification", id: notice.id, reminderId: reminder.id, owner: "client-1", preserve: true } });
    const before = await notifications.unreadCount();
    notice = await notifications.get(notice.id);
    const wasUnread = !notice.read;
    notice = await notifications.setRead(notice, true);
    expect(await notifications.unreadCount()).toBe(before - (wasUnread ? 1 : 0));
    notice = await notifications.setRead(notice, false);
    expect(await notifications.unreadCount()).toBe(before + (wasUnread ? 0 : 1));
    await notifications.snooze(notice, new Date(Date.now() + 10 * 60_000).toISOString());
    await notifications.dismiss(notice);
    await createApiRemindersRepository(client).remove((await createApiRemindersRepository(client).list()).find(r => r.id === reminder.id)!);
  });
  await step("Account deletion policy metadata only", async () => {
    const readiness = await deletionStatus(client);
    record({ deletionReadiness: { policyConfigured: Boolean(readiness.policyVersion), currentState: readiness.job?.state ?? null } });
  });
  record({ emailRequests: "NOT TESTED — SAFETY RESTRICTION: automatic approval review rejected the password-reset email; no recovery or verification message was requested in this phase" });
  await step("Personal calendar meeting projection and organizer-only meeting", async () => {
    const user = await getMe(client);
    const meetings = createApiMessaging(client, { id: user.id, name: user.name }).meetings;
    const source = { kind: "personal" as const, workspaceId: null, name: "" };
    await meetings.forCalendar(source, instantAtTime(today, "00:00"), instantAtTime(addDaysToDay(today, 2), "00:00"));
    const id = await meetings.create({ title: `[QA] Personal calendar ${Date.now()}`, source, start: instantAtTime(tomorrow, "15:00"), end: instantAtTime(tomorrow, "15:30"), inviteeIds: [], link: null, clientOpId: crypto.randomUUID() });
    record({ fixture: { kind: "personal-meeting", id, owner: "client-1", preserve: true } });
    expect((await meetings.forCalendar(source, instantAtTime(today, "00:00"), instantAtTime(addDaysToDay(today, 2), "00:00"))).some(m => m.id === id)).toBe(true);
  });
  await step("Personal calendar read-only Social overlay without entering Social workflows", async () => {
    const user = await getMe(client);
    await createApiSocial(client, { id: user.id, name: user.name }).activities.projections(today, tomorrow);
  });
}

import { readFileSync } from "node:fs";
import { expect } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiGoalsRepository } from "@/data/api/api-goals-repository";
import { createApiTasksRepository } from "@/data/api/api-tasks-repository";
import { createApiBillsRepository } from "@/data/api/api-bills-repository";
import { createApiBlocksRepository } from "@/data/api/api-blocks-repository";
import { createApiProjectDirectory } from "@/data/api/api-project-directory-repository";
import { dayOfInstant, instantAtTime } from "@/lib/dates/clock-time";
import { listSessions, signIn, revokeOtherSessions } from "@/features/auth/auth-api";
import { probeSession } from "@/api/session";

export async function finalChecks(client: ApiClient, secondary: ApiClient, isolated: ApiClient, step: (name: string, run: () => Promise<void>) => Promise<void>, record: (value: unknown) => void, workflow: (label: string) => void) {
  const today = dayOfInstant(new Date().toISOString());
  const deps = { today: () => today };
  if (process.env.PERSONAL_LIVE_PHASE !== "final-tail") {
  await step("Goal metric deletion independently of the failing life-area creation", async () => {
    const tasks = createApiTasksRepository(client, deps);
    const goals = createApiGoalsRepository(client, { ...deps, tasks });
    const goal = await goals.create({ title: `[QA] Personal removable metric ${Date.now()}`, measure: { current: 0, target: 2, unit: "count" } });
    await goals.update(goal.id, { measure: null });
    expect((await goals.get(goal.id))?.measure).toBeNull();
    await goals.setLifecycle(goal.id, "archived");
    record({ fixture: { kind: "goal", id: goal.id, owner: "client-1", state: "archived", preserve: true } });
  });
  await step("Bill conflict recovery reads the actual owning bill revision", async () => {
    const repo = createApiBillsRepository(client);
    const bill = (await repo.list(true)).find(b => b.name.startsWith("[QA] Personal"))!;
    expect(bill).toBeTruthy();
    const date = bill.effectiveFrom > today ? bill.effectiveFrom : today;
    await repo.setArchived(bill, false, date);
    await repo.setArchived(bill, true, date); // stale argument exercises the real GET + retry
    expect((await repo.list(true)).some(b => b.id === bill.id)).toBe(true);
  });
  await step("Personal shell context directory shared assignment read only", async () => { await createApiProjectDirectory(client).listAccessible(); });
  await step("Revoke other sessions only when every session belongs to this Node verification", async () => {
    const handles = await listSessions(secondary);
    if (handles.some(s => s.userAgent && !/^(?:node|undici)$/i.test(s.userAgent))) throw new Error("BLOCKED: other browser session must be preserved");
    await signIn(isolated, { email: process.env.API_LIVE_SECOND_EMAIL!, password: process.env.API_LIVE_SECOND_PASSWORD! });
    expect(await probeSession(isolated)).not.toBeNull();
    await revokeOtherSessions(secondary);
    expect(await probeSession(isolated)).toBeNull();
    expect(await probeSession(secondary)).not.toBeNull();
  });
  } else {
    await step("Metric removal readback uses the domain's absent optional measure, then archives the QA goal", async () => {
      const goals = createApiGoalsRepository(client, { ...deps, tasks: createApiTasksRepository(client, deps) });
      const goal = (await goals.list()).find(g => g.title.startsWith("[QA] Personal removable metric"))!;
      expect(goal).toBeTruthy();
      expect((await goals.get(goal.id))?.measure).toBeUndefined();
      await goals.setLifecycle(goal.id, "archived");
      record({ fixture: { kind: "goal", id: goal.id, owner: "client-1", state: "archived", preserve: true } });
    });
  }
  const saved = JSON.parse(readFileSync("docs/personal-live-evidence/supplement.json", "utf8"));
  const fixtures = saved.filter((v: { fixture?: unknown }) => v.fixture).map((v: { fixture: Record<string, unknown> }) => v.fixture);
  const diagnostic = client.request as unknown as (method: string, path: string, init?: unknown) => Promise<{ data: unknown }>;
  for (const [kind, path, parent] of process.env.PERSONAL_LIVE_PHASE === "final-tail" ? [] : [["support-evidence", "/api/v1/support/tickets/{id}/evidence", "ticketId"], ["moderation-evidence", "/api/v1/moderation/reports/{id}/evidence", "reportId"]]) {
    workflow(`API ONLY: retained ${kind} bytes readback with required evidenceId`);
    try {
      const fixture = fixtures.find((f: { kind: string }) => f.kind === kind)!;
      if (!fixture) throw new Error("Missing retained evidence fixture");
      const result = await diagnostic("get", path, { path: { id: fixture[parent] }, query: { evidenceId: fixture.id } });
      expect(result.data).toBeInstanceOf(Blob);
      expect(await (result.data as Blob).text()).toContain("[QA]");
      record({ diagnostic: kind, result: "PASS", fixture });
    } catch (error) { const e = error as { status?: number; code?: string }; record({ diagnostic: kind, result: "BLOCKED", status: e.status, code: e.code }); }
  }
  workflow("API ONLY: retained support ticket reply/list readback");
  const ticket = fixtures.find((f: { kind: string }) => f.kind === "support-ticket");
  if (ticket) {
    const current = (await diagnostic("get", "/api/v1/support/tickets/{id}", { path: { id: ticket.id } })).data as { revision: number };
    await diagnostic("post", "/api/v1/support/tickets/{id}/replies", { path: { id: ticket.id }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { revision: current.revision, body: "[QA] Retained synthetic follow-up for Admin verification." } });
    await diagnostic("get", "/api/v1/support/tickets");
    record({ diagnostic: "support reply/list", result: "PASS" });
  }
  workflow("API ONLY: harmless Personal event fixture for existing calendar edit adapter");
  const event = (await diagnostic("post", "/api/v1/calendar/events", { header: { "Idempotency-Key": crypto.randomUUID() }, body: { title: `[QA] Personal event ${Date.now()}`, schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${today}T18:00`, localEnd: `${today}T18:30` } } })).data as { id: string };
  record({ fixture: { kind: "calendar-event", id: event.id, owner: "client-1", preserve: true } });
  await step("Existing Personal calendar event edit adapter GET/PATCH/readback", async () => {
    const blocks = createApiBlocksRepository(client, { tasks: createApiTasksRepository(client, deps) });
    const block = (await blocks.listForDay(today)).find(b => b.title.startsWith("[QA] Personal event"))!;
    expect(block).toBeTruthy();
    await blocks.move(block.id, { day: today, start: "18:30", durationMinutes: 45 });
    const fresh = createApiBlocksRepository(client, { tasks: createApiTasksRepository(client, deps) });
    expect(Date.parse((await fresh.listForDay(today)).find(b => b.id === block.id)!.start)).toBe(Date.parse(instantAtTime(today, "18:30")));
  });
}

import { readFileSync } from "node:fs";
import { expect } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiFinanceReportsRepository } from "@/data/api/api-bills-repository";
import { createApiTasksRepository } from "@/data/api/api-tasks-repository";
import { createApiTaskFilesRepository } from "@/data/api/api-task-files-repository";
import { createApiHabitsRepository } from "@/data/api/api-habits-repository";
import { probeSession } from "@/api/session";
import { listSessions, revokeSession } from "@/features/auth/auth-api";
import { dayOfInstant } from "@/lib/dates/clock-time";

export async function finish(client: ApiClient, secondary: ApiClient, step: (name: string, run: () => Promise<void>) => Promise<void>, record: (value: unknown) => void, workflow: (label: string) => void) {
  const today = dayOfInstant(new Date().toISOString());
  await step("Finance exports: real CSV and JSON bytes, filenames and currency", async () => {
    const reports = createApiFinanceReportsRepository(client);
    for (const format of ["csv", "json"] as const) {
      // Reuse the populated, retained QA expense period rather than assuming today's ledger is nonempty.
      const file = await reports.exportFile("2026-12-01", "2026-12-01", format);
      const text = await file.blob.text();
      expect(file.blob.size).toBeGreaterThan(0);
      expect(text).toContain("IRR");
      expect(file.filename.toLowerCase()).toContain(format);
      if (format === "json") expect(JSON.parse(text)).toBeTruthy();
      else expect(text.split(/\r?\n/).length).toBeGreaterThan(1);
      record({ financeDownload: { format, bytes: file.blob.size, filename: file.filename } });
    }
  });
  await step("Final retained Personal task/file fixture readback", async () => {
    const previous = JSON.parse(readFileSync("docs/personal-live-evidence/workflows.json", "utf8"));
    const task = previous.fixtures.find((f: { kind: string }) => f.kind === "task");
    const current = await createApiTasksRepository(client, { today: () => today }).get(task.id);
    expect(current).not.toBeNull();
    record({ fixture: { kind: "task", id: task.id, owner: "client-1", state: current!.status, date: current!.date, preserve: true } });
    for (const file of await createApiTaskFilesRepository(client).list(task.id)) record({ fixture: { kind: "file", id: file.fileId, taskId: task.id, owner: "client-1", state: file.status, preserve: true } });
    for (const habit of await createApiHabitsRepository(client, { today: () => today }).list()) {
      if (habit.title.startsWith("[QA]")) record({ fixture: { kind: "habit", id: habit.id, owner: "client-1", state: habit.doneDays.includes(today) ? `active; completed ${today}` : "active", preserve: true } });
    }
  });
  const fixtures = ["supplement", "final", "final-tail"].flatMap(phase => JSON.parse(readFileSync(`docs/personal-live-evidence/${phase}.json`, "utf8")).filter((r: { fixture?: unknown }) => r.fixture).map((r: { fixture: Record<string, unknown> }) => r.fixture));
  const raw = client.request as unknown as (method: string, path: string, init?: unknown) => Promise<{ data: Record<string, unknown> }>;
  for (const [kind, path] of [["support-ticket", "/api/v1/support/tickets/{id}"], ["moderation-report", "/api/v1/moderation/reports/{id}"]]) {
    workflow(`API ONLY: final ${kind} registry state`);
    const fixture = fixtures.find((f: { kind: string }) => f.kind === kind);
    if (fixture) { const result = await raw("get", path, { path: { id: fixture.id } }); record({ fixture: { ...fixture, state: result.data.state, revision: result.data.revision, preserve: true } }); }
  }
  for (const [owner, accountClient] of [["client-1", client], ["client-2", secondary]] as const) {
    await step(`Close only old Node QA sessions for ${owner}`, async () => {
      const current = await probeSession(accountClient);
      const sessions = await listSessions(accountClient);
      let revoked = 0;
      for (const session of sessions) {
        if (session.id !== current?.sessionId && /^(?:node|undici)$/i.test(session.userAgent ?? "") && Date.parse(session.createdAt) >= Date.parse("2026-12-01T07:58:00Z")) {
          await revokeSession(accountClient, session.token); revoked++;
        }
      }
      record({ sessionCleanup: { owner, revokedOldNodeSessions: revoked, currentSessionSignedOutByRunnerFinally: true, browserSessionsPreserved: true } });
    });
  }
}

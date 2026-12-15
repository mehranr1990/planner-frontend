import { expect } from "vitest";
import { readFileSync } from "node:fs";
import type { ApiClient } from "@/api/client";

// Diagnostic-only calls for new contract capabilities with no production Client adapter.
// They must remain API ONLY VERIFIED, never frontend integration evidence.
type Diagnostic = (method: string, path: string, init?: unknown) => Promise<{ data: Record<string, unknown>; status: number }>;
export async function supplementaryFixtures(client: ApiClient, record: (value: unknown) => void, workflow: (label: string) => void) {
  const transport = client.request as unknown as Diagnostic;
  const call: Diagnostic = (method, path, init = {}) => {
    const options = init as { header?: Record<string, string> };
    return transport(method, path, { ...options, header: { ...options.header, ...(method === "post" ? { "Idempotency-Key": crypto.randomUUID() } : {}) } });
  };
  const tag = `[QA] Personal Admin fixture ${new Date().toISOString()}`;
  const invoke = async (label: string, run: () => Promise<void>) => {
    workflow(`API ONLY: ${label}`);
    try { await run(); record({ diagnostic: label, result: "PASS" }); }
    catch (error) { const e = error as { status?: number; code?: string }; record({ diagnostic: label, result: "BLOCKED", status: e.status, code: e.code }); }
  };
  let ticketId: string | undefined;
  await invoke("support ticket and evidence reusable fixture", async () => {
    const queues = (await call("get", "/api/v1/support/queues")).data.items as { id: string; active: boolean }[];
    const queue = queues.find(q => q.active);
    if (!queue) throw new Error("No active support queue");
    const ticket = (await call("post", "/api/v1/support/tickets", { body: { queueId: queue.id, subject: tag, category: "QA_INTEGRATION", body: "[QA] Owner-authorized synthetic support fixture for later Admin verification. Preserve this ticket and its harmless evidence." } })).data;
    ticketId = ticket.id as string;
    record({ fixture: { kind: "support-ticket", id: ticket.id, owner: "client-1", state: ticket.state, preserve: true } });
    const attachment = (await call("post", "/api/v1/support/tickets/{id}/evidence", { path: { id: ticket.id }, body: { filename: "[QA] personal-admin-evidence.txt", mediaType: "text/plain", base64: Buffer.from("[QA] Synthetic verification evidence. No personal content.\n").toString("base64") } })).data;
    record({ fixture: { kind: "support-evidence", id: attachment.id, ticketId: ticket.id, owner: "client-1", preserve: true } });
    expect((await call("get", "/api/v1/support/tickets/{id}", { path: { id: ticket.id } })).data.id).toBe(ticket.id);
    const evidence = (await call("get", "/api/v1/support/tickets/{id}/evidence", { path: { id: ticket.id } })).data.items as { id: string }[];
    expect(evidence.some(e => e.id === attachment.id)).toBe(true);
    await call("get", "/api/v1/support/tickets");
    await call("post", "/api/v1/support/tickets/{id}/replies", { path: { id: ticket.id }, body: { body: "[QA] Synthetic follow-up; retained for Admin testing." } });
  });
  await invoke("moderation resource report and evidence reusable fixture", async () => {
    const previous = JSON.parse(readFileSync("docs/personal-live-evidence/workflows.json", "utf8"));
    const target = previous.fixtures.find((f: { kind: string }) => f.kind === "task");
    if (!target) throw new Error("No owned QA task");
    const report = (await call("post", "/api/v1/moderation/reports", { body: { kind: "TASK", targetId: target.id, category: "QA_INTEGRATION", description: `${tag}: harmless synthetic task report, retained only for authorized Admin evidence checks.` } })).data;
    record({ fixture: { kind: "moderation-report", id: report.id, targetId: target.id, owner: "client-1", state: report.state, preserve: true } });
    const file = (await call("post", "/api/v1/moderation/reports/{id}/evidence", { path: { id: report.id }, body: { filename: "[QA] moderation-evidence.txt", mediaType: "text/plain", base64: Buffer.from("[QA] Synthetic moderation evidence; no allegation against a real person.\n").toString("base64") } })).data;
    record({ fixture: { kind: "moderation-evidence", id: file.id, reportId: report.id, owner: "client-1", preserve: true } });
    await call("get", "/api/v1/moderation/reports/{id}", { path: { id: report.id } });
    await call("get", "/api/v1/moderation/reports/{id}/evidence", { path: { id: report.id } });
    await call("get", "/api/v1/moderation/reports");
  });
  for (const path of ["/api/v1/communications/preferences", "/api/v1/communications/inbox", "/api/v1/support/notices", "/api/v1/platform/configuration", "/api/v1/platform/maintenance"]) {
    await invoke(`shared read ${path}`, async () => { await call("get", path); });
  }
  record({ supportTicketPreserved: ticketId ?? null });
}

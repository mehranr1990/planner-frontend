import { expect } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiGoalsRepository } from "@/data/api/api-goals-repository";
import { createApiTasksRepository } from "@/data/api/api-tasks-repository";
import { getMe, updateMe } from "@/features/auth/auth-api";
import { startExport, exportStatus, downloadExport } from "@/features/auth/account-lifecycle-api";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { readFileSync } from "node:fs";

// One targeted recheck after the owner repaired production access; not a 5xx retry loop.
export async function postRepair(client: ApiClient, step: (name: string, run: () => Promise<void>) => Promise<void>, record: (value: unknown) => void) {
  if (["export-ready", "export-status"].includes(process.env.PERSONAL_LIVE_PHASE!)) {
    await step("Post-repair existing export readiness and genuine download", async () => {
      const saved = JSON.parse(readFileSync("docs/personal-live-evidence/post-repair.json", "utf8"));
      const id = saved.find((r: { fixture?: { kind: string } }) => r.fixture?.kind === "export").fixture.id;
      const job = await exportStatus(client, id);
      record({ fixture: { kind: "export", id, state: job.state, owner: "client-1", preserve: true } });
      if (process.env.PERSONAL_LIVE_PHASE === "export-status") {
        record({ exportStatusOnly: true, downloadNotAttempted: "automatic approval rejected private payload transfer; explicit permission pending" });
        return;
      }
      if (job.state !== "READY" || !job.downloadProof) throw new Error("BLOCKED: existing export not READY with a genuine fresh proof; no polling loop");
      const file = await downloadExport(client, job.id, job.downloadProof);
      const payload = JSON.parse(await file.text());
      expect(file.size).toBeGreaterThan(0);
      expect(payload).toBeTruthy();
      record({ accountExportDownload: { id, bytes: file.size, validJson: true } });
    });
    return;
  }
  await step("Post-repair profile update/readback and restore", async () => {
    const original = await getMe(client);
    let changed = false;
    try {
      await updateMe(client, { name: `${original.name} [QA] recheck` }); changed = true;
      expect((await getMe(client)).name).toBe(`${original.name} [QA] recheck`);
    } finally { if (changed) await updateMe(client, { name: original.name }); }
    expect((await getMe(client)).name).toBe(original.name);
  });
  await step("Post-repair actual goal adapter creates Life area and archives QA goal", async () => {
    const deps = { today: () => dayOfInstant(new Date().toISOString()) };
    const goals = createApiGoalsRepository(client, { ...deps, tasks: createApiTasksRepository(client, deps) });
    const area = "[QA] Resume Life area 2026-12-03";
    const goal = await goals.create({ title: "[QA] Resume Life area binding 2026-12-03", area });
    record({ fixture: { kind: "goal", id: goal.id, owner: "client-1", preserve: true, state: "created with retained QA Life area" } });
    expect((await goals.get(goal.id))?.area).toBe(area);
    await goals.setLifecycle(goal.id, "archived");
    record({ fixture: { kind: "goal", id: goal.id, owner: "client-1", preserve: true, state: "archived" } });
  });
  await step("Post-repair account export request and status through actual adapter", async () => {
    const job = await startExport(client, process.env.API_LIVE_PASSWORD!, crypto.randomUUID());
    record({ fixture: { kind: "export", id: job.id, owner: "client-1", preserve: true, state: job.state } });
    expect((await exportStatus(client, job.id)).id).toBe(job.id);
    // No repeated poll, invented READY state or proof capture.
  });
}

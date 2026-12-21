import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { newIdempotencyKey } from "@/api/client";
import { createApiGuestAccess, recipientReasonOf } from "./api-guest-access";
import { createApiNotificationCenter } from "./api-notification-center";
import { createApiProjectGoals } from "./api-project-goals";
import { createApiProjectWorkInsights } from "./api-project-work-insights";
import { createApiRecoveryRepository } from "./api-recovery";
import { createApiServerFigures } from "./api-server-figures";
import { catalogVersion } from "./api-retention";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P03 closure · env-gated local-live journeys through the Client's own adapters against a LOCAL Backend with
 * an isolated synthetic database (never production). Synthetic accounts are registered through the real
 * sign-up operation and verified through the real verification link read from the local mail sink
 * (API_LIVE_MAIL_SINK); nothing bypasses authentication, authorisation or privacy gates.
 *   API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN API_LIVE_EMAIL API_LIVE_PASSWORD API_LIVE_MAIL_SINK
 */

type Outcome = "PASS" | "FAIL";
const results: { op: string; outcome: Outcome; note: string }[] = [];
async function step(op: string, run: () => Promise<string | void>) {
  try {
    results.push({ op, outcome: "PASS", note: (await run()) ?? "" });
  } catch (error) {
    const e = error as { code?: string; status?: number; message?: string };
    results.push({ op, outcome: "FAIL", note: `${e.code ?? e.status ?? ""} ${e.message ?? String(error)}`.trim() });
  }
}
afterAll(() => {
  console.log("P03 CLOSURE LIVE RESULTS\n" + results.map((r) => `${r.outcome.padEnd(5)} ${r.op}${r.note ? " — " + r.note : ""}`).join("\n"));
});

const origin = process.env.API_LIVE_ORIGIN!;
const trusted = process.env.API_LIVE_TRUSTED_ORIGIN!;
const sink = process.env.API_LIVE_MAIL_SINK;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = "Synthetic-Pass-2026!";

async function register(email: string, name: string, verify: boolean) {
  const headers = { "Content-Type": "application/json", Origin: trusted };
  // Sign-up is rate limited (a few per ten seconds): honour Retry-After rather than bypass it.
  let up: Response;
  for (let attempt = 0; ; attempt += 1) {
    up = await fetch(`${origin}/api/v1/auth/sign-up/email`, { method: "POST", headers, body: JSON.stringify({ name, email, password: PASSWORD, callbackURL: `${trusted}/verify-email` }) });
    if (up.status !== 429 || attempt > 4) break;
    await sleep((Number(up.headers.get("Retry-After")) || 10) * 1000 + 500);
  }
  if (up.status >= 300) throw new Error("sign-up " + up.status);
  if (!verify) return;
  await sleep(400);
  const files = readdirSync(sink!).map((file) => join(sink!, file)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const mail = files.map((file) => JSON.parse(readFileSync(file, "utf8")) as { to: string; url?: string; kind: string }).find((item) => item.to === email && item.kind === "verify-email");
  if (!mail?.url) throw new Error("no verification mail");
  const response = await fetch(mail.url, { redirect: "manual", headers: { Origin: trusted } });
  if (response.status >= 400) throw new Error("verify " + response.status);
}

describe.skipIf(!liveConfigured || !sink)("P03 closure (live, local)", () => {
  it("runs the guest, analytics, goals, notification and recovery journeys", async () => {
    const stamp = Date.now().toString(36);
    const ownerEmail = `p03-owner-${stamp}@example.test`;
    const guestEmail = `p03-guest-${stamp}@example.test`;
    const lateEmail = `p03-late-${stamp}@example.test`;
    const unverifiedEmail = `p03-unverified-${stamp}@example.test`;
    const strangerEmail = `p03-stranger-${stamp}@example.test`;
    await step("register synthetic accounts (real sign-up + real verification link)", async () => {
      await register(ownerEmail, "Olivia Owner", true);
      await register(guestEmail, "Gavin Guest", true);
      await register(lateEmail, "Lena Late", true);
      await register(strangerEmail, "Sam Stranger", true);
      await register(unverifiedEmail, "Ulla Unverified", false);
    });
    // Sign-in is rate limited per ten seconds: honour it rather than bypass it.
    const signedIn = async (email: string) => {
      await sleep(11_000);
      return liveSession({ email, password: PASSWORD });
    };
    const owner = await signedIn(ownerEmail);
    const guest = await signedIn(guestEmail);
    const late = await signedIn(lateEmail);
    const stranger = await signedIn(strangerEmail);
    const ownerGuests = createApiGuestAccess(owner.client);
    const guestGuests = createApiGuestAccess(guest.client);
    const strangerGuests = createApiGuestAccess(stranger.client);
    let projectId = "";
    let taskId = "";
    let otherTaskId = "";
    try {
      await step("owner creates a Project and tasks through the Backend", async () => {
        projectId = crypto.randomUUID();
        const version = await catalogVersion(owner.client, "PROJECT");
        await owner.client.request("post", "/api/v1/projects", { header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: projectId, title: `P03 live ${stamp}`, retentionPolicyVersion: version } });
        taskId = crypto.randomUUID();
        otherTaskId = crypto.randomUUID();
        await owner.client.request("post", "/api/v1/projects/{id}/tasks", { path: { id: projectId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: taskId, title: "Shared task" } });
        await owner.client.request("post", "/api/v1/projects/{id}/tasks", { path: { id: projectId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: otherTaskId, title: "Private task" } });
      });
      const base = { target: { kind: "TASK" as const, id: "" }, capabilities: ["read" as const], grantExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() };
      const invite = (email: string, over: Partial<typeof base> = {}) => ownerGuests.invite(projectId, { ...base, target: { kind: "TASK", id: taskId }, email, ...over });

      await step("decision 4: unregistered e-mail → explicit RECIPIENT_NOT_REGISTERED, nothing created", async () => {
        const error = await invite(`nobody-${stamp}@example.test`).catch((caught: unknown) => caught);
        expect(recipientReasonOf(error)).toBe("RECIPIENT_NOT_REGISTERED");
        expect((await ownerGuests.list(projectId)).offers).toHaveLength(0);
      });
      await step("decision 4: registered but unverified → RECIPIENT_NOT_VERIFIED, nothing created", async () => {
        const error = await invite(unverifiedEmail).catch((caught: unknown) => caught);
        expect(recipientReasonOf(error)).toBe("RECIPIENT_NOT_VERIFIED");
        expect((await ownerGuests.list(projectId)).offers).toHaveLength(0);
      });
      await step("decision 4: a non-member learns nothing about any address", async () => {
        for (const email of [guestEmail, `nobody-${stamp}@example.test`, unverifiedEmail]) {
          const error = await strangerGuests.invite(projectId, { ...base, target: { kind: "TASK", id: taskId }, email }).catch((caught: unknown) => caught);
          expect(recipientReasonOf(error)).toBeNull();
          expect((error as { code?: string }).code ?? (error as { status?: number }).status).toBeTruthy();
        }
      });
      let first: Awaited<ReturnType<typeof invite>>;
      await step("invite a verified account → real offer with a one-time proof", async () => {
        first = await invite(guestEmail);
        expect(first.proof).toHaveLength(43);
        expect(first.offer.state).toBe("PENDING");
      });
      await step("decision 2: the persisted list shows the pending offer by name, scope, rights and expiry (new session read)", async () => {
        const fresh = await signedIn(ownerEmail);
        const list = await createApiGuestAccess(fresh.client).list(projectId);
        fresh.end();
        const row = list.offers.find((offer) => offer.id === first.offer.id);
        expect(row).toMatchObject({ state: "PENDING", recipientName: "Gavin Guest", target: { kind: "TASK", id: taskId }, capabilities: ["read"] });
        expect(row!.grantExpiresAt).toBeTruthy();
        expect(JSON.stringify(list)).not.toContain(guestEmail);
        expect(JSON.stringify(list)).not.toContain(first.proof!);
      });
      await step("the wrong account cannot use the proof; the right one previews and accepts", async () => {
        await expect(createApiGuestAccess(late.client).accept(first.offer.id, first.proof!, first.offer.revision)).rejects.toBeTruthy();
        expect((await guestGuests.preview(first.proof!)).contextLabel).toBe("Project");
        const accepted = await guestGuests.accept(first.offer.id, first.proof!, first.offer.revision);
        expect(accepted).toEqual({ projectId, taskId });
      });
      await step("guest reads only the granted task; no other task, no guest list", async () => {
        const read = await guest.client.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId } });
        expect(read.data.title).toBe("Shared task");
        await expect(guest.client.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId: otherTaskId } })).rejects.toBeTruthy();
        await expect(guestGuests.list(projectId)).rejects.toBeTruthy();
        await expect(strangerGuests.list(projectId)).rejects.toBeTruthy();
      });
      let grantId = "";
      await step("decision 2: the list shows the granted access (ACTIVE) with its expiry", async () => {
        const list = await ownerGuests.list(projectId);
        const grant = list.grants.find((item) => item.status === "ACTIVE");
        expect(grant).toMatchObject({ recipientName: "Gavin Guest", target: { kind: "TASK", id: taskId } });
        grantId = grant!.id;
        expect(Date.parse(grant!.expiresAt)).toBeGreaterThan(Date.now());
      });
      await step("decision 2: revoke from the persistent list → guest loses access; list reads REVOKED", async () => {
        const grant = (await ownerGuests.list(projectId)).grants.find((item) => item.id === grantId)!;
        await ownerGuests.revokeGrant(projectId, grantId, grant.revision);
        await expect(guest.client.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId } })).rejects.toBeTruthy();
        expect((await ownerGuests.list(projectId)).grants.find((item) => item.id === grantId)!.status).toBe("REVOKED");
      });
      await step("decision 3: a pending offer can be revoked from the list and then cannot be accepted", async () => {
        const offer = await invite(lateEmail);
        const row = (await ownerGuests.list(projectId)).offers.find((item) => item.id === offer.offer.id)!;
        expect(row.state).toBe("PENDING");
        await ownerGuests.revokeOffer(projectId, offer.offer.id);
        expect((await ownerGuests.list(projectId)).offers.find((item) => item.id === offer.offer.id)!.state).toBe("REVOKED");
        await expect(createApiGuestAccess(late.client).accept(offer.offer.id, offer.proof!, row.revision + 1)).rejects.toBeTruthy();
      });
      await step("decision 3: an expired grant no longer gives access and reads EXPIRED", async () => {
        const short = await invite(guestEmail, { grantExpiresAt: new Date(Date.now() + 6_000).toISOString() });
        await guestGuests.accept(short.offer.id, short.proof!, short.offer.revision);
        await guest.client.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId } });
        await sleep(7_000);
        await expect(guest.client.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId } })).rejects.toBeTruthy();
        const list = await ownerGuests.list(projectId);
        expect(list.grants.some((item) => item.status === "EXPIRED")).toBe(true);
      });

      await step("decision 5: Project analytics are the server's figures (no derivation, unknown ≠ 0)", async () => {
        const now = new Date().toISOString();
        const summary = await createApiProjectWorkInsights(owner.client, { today: () => owner.today, now: () => now }).reports.summary(projectId, { range: "4w", weekStartsOn: 6 });
        expect(summary.kpis.total).toBe(2);
        expect(summary.kpis.done).toBe(0);
        expect(summary.kpis.cycleMedianDays).toBeNull();
        expect(summary.scope).toEqual([]);
        expect(summary.byStatus.map((item) => item.statusId)).toEqual(["OPEN", "IN_PROGRESS", "DONE", "CANCELED"]);
        const figures = await createApiServerFigures(owner.client).project(projectId, { fromAt: new Date(Date.parse(now) - 30 * 86_400_000).toISOString(), toAt: now });
        expect(figures.report?.taskCount).toBe(2);
        return `kpis ${JSON.stringify(summary.kpis)}`;
      });
      await step("analytics refused to a non-member (absent, not zero)", async () => {
        const figures = await createApiServerFigures(stranger.client).project(projectId, { fromAt: new Date(Date.now() - 86_400_000).toISOString(), toAt: new Date().toISOString() });
        expect(figures).toMatchObject({ report: null, analytics: null });
      });
      await step("FND-6: Project goal create → progress → complete (server progress)", async () => {
        const goals = createApiProjectGoals(owner.client);
        const goal = await goals.create(projectId, { title: "Ship it", horizon: "SHORT_TERM", description: "", milestoneId: null });
        const updated = await goals.update(projectId, goal.id, { progress: 40 });
        expect(updated.progress).toBe(40);
        const done = await goals.update(projectId, goal.id, { status: "COMPLETED" });
        expect(done.status).toBe("COMPLETED");
        expect((await goals.list(projectId)).map((item) => item.id)).toContain(goal.id);
      });
      await step("FND-2: notification center reads for each person; read-state operations exist only where the source has one", async () => {
        const center = createApiNotificationCenter(guest.client);
        const page = await center.list({});
        expect(Array.isArray(page.items)).toBe(true);
        for (const item of page.items.filter((entry) => center.canMarkRead(entry)).slice(0, 2)) await center.markRead(item);
        return `${page.items.length} items; unread ${page.unreadCount}; truncated ${page.truncated}`;
      });
      await step("FND-1: recoverable-items directory and custodian status (active Project)", async () => {
        const recovery = createApiRecoveryRepository(owner.client);
        expect(await recovery.list()).toEqual([]);
        expect((await recovery.status("PROJECT", projectId)).state).toBe("ACTIVE");
      });
    } finally {
      owner.end();
      guest.end();
      late.end();
      stranger.end();
      vi.unstubAllGlobals();
    }
    const failed = results.filter((item) => item.outcome === "FAIL");
    expect(failed, failed.map((item) => `${item.op}: ${item.note}`).join("\n")).toEqual([]);
  }, 300_000);
});

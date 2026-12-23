import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { typedAs, type ApiClient } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";
import type { MessagingRepository } from "../messaging-repositories";
import { stagedAnnouncementFiles } from "./sh5-staging";

/*
 * P08 SH-5 live journey (scratch Backend) through the REAL adapters the UI uses (repo.shared.sh5 + repo.announcements).
 * Accounts: P08_ACCOUNTS = { accounts: [A,B,C,D] } — A = Team owner (announcement manager), B = Team member,
 * C = outsider (no team), D = owner of ANOTHER team (wrong workspace). Lines: PASS / FAIL / INFO / POLICY-BLOCKED.
 * Scanner is disabled locally: completion is refused (403) and is recorded as POLICY-BLOCKED, never faked READY.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function pacedFetch(real: typeof fetch): typeof fetch {
  let queue: Promise<unknown> = Promise.resolve();
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const run = async () => {
      if (url.includes("/api/v1/auth/sign-in")) await sleep(4_000);
      const response = await real(input, init);
      if (response.status !== 429) return response;
      await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 2_000);
      return real(input, init);
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

const lines: string[] = [];
const say = (tag: string, text: string) => lines.push(`${tag.padEnd(14)} ${text}`);
const reasonOf = (error: unknown) => {
  const e = error as { code?: string; status?: number; message?: string };
  return `${e.code ?? ""}${e.status ? ` HTTP ${e.status}` : ""}`.trim() || String(error);
};
async function ok<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    say("PASS", `${step}${info ? ` — ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    say("FAIL", `${step} — ${reasonOf(error)} ${(error as Error).message}`);
    return undefined;
  }
}
async function refused(step: string, run: () => Promise<unknown>, codes: string[]) {
  try {
    const value = await run();
    say("FAIL", `${step} — allowed (expected ${codes.join("/")}): ${JSON.stringify(value)}`);
  } catch (error) {
    const code = reasonOf(error);
    const match = codes.some((c) => code.includes(c));
    say(match ? "PASS" : "FAIL", `${step} — refused as ${code}${match ? "" : ` (expected ${codes.join("/")})`}`);
  }
}

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}
const statusOf = async (call: () => Promise<unknown>) => {
  try {
    await call();
    return 200;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }
};

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("SH-5 announcement controls and attachments (live)", () => {
  it("pin / withdraw / schedule-cancel / attachments: successes and refusals", { timeout: 1_500_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC, accD] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const C = await liveSession(login(accC!));
    const D = await liveSession(login(accD!));
    const make = async (session: { client: ApiClient }, account: Account): Promise<MessagingRepository> => createApiMessaging(session.client, { id: (await who(session.client)).id, name: account.name });
    const [mA, mB, mC, mD] = [await make(A, accA!), await make(B, accB!), await make(C, accC!), await make(D, accD!)];
    const sh = (repo: MessagingRepository) => {
      if (!repo.shared) throw new Error("no shared repository");
      return repo.shared.sh5;
    };
    const stamp = Date.now().toString(36);
    try {
      // ── Workspace: Team owned by A, B joins as member, C outsider, D owns another team ──
      const reposA = createApiTeamRepositories(A.client);
      const team = await ok("A creates a Team", () => reposA.teams.create({ name: `sh5-${stamp}`, planningMode: "weekly" }), (t) => `id ${t.id}`);
      const other = await ok("D creates ANOTHER Team", () => createApiTeamRepositories(D.client).teams.create({ name: `sh5-other-${stamp}`, planningMode: "weekly" }), (t) => `id ${t.id}`);
      if (!team) return;
      await ok("A invites B as MEMBER", () => reposA.teamInvitations.send(team.id, { emails: [accB!.email], role: "member" }));
      const reposB = createApiTeamRepositories(B.client);
      await ok("B accepts the invitation", async () => {
        const invites = await reposB.teamInvitations.listMine();
        if (!invites.length) throw new Error("no invitation for B");
        return reposB.teamInvitations.accept(invites[0]!.id);
      });
      const source: MsgSource = { kind: "team", workspaceId: team.id, name: team.name };
      const publish = (repo: MessagingRepository, title: string, over: { scheduleAt?: string | null; requireAck?: boolean } = {}) =>
        repo.announcements.publish({
          workspace: source,
          title,
          body: `${title} body`,
          audience: { kind: "workspace", label: team.name, memberIds: [] },
          pinDays: null,
          requireAck: over.requireAck ?? false,
          scheduleAt: over.scheduleAt ?? null,
          clientOpId: crypto.randomUUID(),
        });

      // ── Access hints ──
      const accessA = await ok("A announcement access", () => mA.announcements.access(team.id, "team"), (x) => `canPublish ${x.canPublish}`);
      const accessB = await ok("B announcement access", () => mB.announcements.access(team.id, "team"), (x) => `canPublish ${x.canPublish}`);
      if (accessA?.canPublish !== true) say("FAIL", "A should be able to publish");
      if (accessB?.canPublish !== false) say("FAIL", "B (member) should NOT be able to publish");

      // ── Seed: three published announcements, one scheduled ──
      const id1 = await ok("A publishes announcement #1 (pin / files)", () => publish(mA, `sh5 one ${stamp}`));
      const id2 = await ok("A publishes announcement #2 (withdraw)", () => publish(mA, `sh5 two ${stamp}`, { requireAck: true }));
      const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const id3 = await ok("A schedules announcement #3 for +3 days", () => publish(mA, `sh5 three ${stamp}`, { scheduleAt: later }));
      if (!id1 || !id2 || !id3) return;

      const controls = await ok("A reads controls", () => sh(mA).controls(team.id, "team"), (c) => `manage ${c.canManage}; cards ${Object.values(c.cards).map((x) => x.state).join(",")}`);
      const card1 = controls?.cards[id1];
      const card2 = controls?.cards[id2];
      const card3 = controls?.cards[id3];
      if (controls?.canManage !== true || card1?.state !== "PUBLISHED" || card2?.state !== "PUBLISHED" || card3?.state !== "SCHEDULED") say("FAIL", `controls shape unexpected: ${JSON.stringify(controls)}`);
      const controlsB = await ok("B (member) reads controls", () => sh(mB).controls(team.id, "team"), (c) => `manage ${c.canManage}; cards ${Object.keys(c.cards).length}`);
      if (controlsB?.canManage !== false) say("FAIL", "member must not get manager controls");
      if (controlsB && (controlsB.cards[id3] || Object.keys(controlsB.cards).length !== 2)) say("FAIL", `member sees unexpected cards: ${JSON.stringify(controlsB.cards)}`);
      else say("PASS", "member sees the 2 published cards, not the scheduled draft");

      // ── PIN (untimed) ──
      await ok("A pins #1 (untimed)", () => sh(mA).pin(id1, card1!.versionId, true));
      const listPinned = await mA.announcements.list(team.id, "team");
      say(listPinned.find((a) => a.id === id1)?.pinned === true && listPinned[0]?.id === id1 ? "PASS" : "FAIL", `feed shows #1 pinned and first (pinnedUntil=${listPinned.find((a) => a.id === id1)?.pinnedUntil})`);
      const memberFeed = await mB.announcements.list(team.id, "team");
      say(memberFeed.find((a) => a.id === id1)?.pinned === true ? "PASS" : "FAIL", "member feed shows the pin");
      await ok("A pins #1 again (idempotent state)", () => sh(mA).pin(id1, card1!.versionId, true));
      await ok("A unpins #1", () => sh(mA).pin(id1, card1!.versionId, false));
      say((await mA.announcements.list(team.id, "team")).find((a) => a.id === id1)?.pinned === false ? "PASS" : "FAIL", "feed shows #1 unpinned");
      await ok("A pins #1 for the later checks", () => sh(mA).pin(id1, card1!.versionId, true));
      // stale If-Match → raw 409 (the adapter's own retry handles it, so prove the raw contract)
      const rawA = typedAs<paths>(A.client);
      const stale = await statusOf(() =>
        rawA.request("patch", "/api/v1/announcements/{id}/versions/{versionId}/pin", { path: { id: id1, versionId: card1!.versionId }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { pinned: false } }),
      );
      say(stale === 409 ? "PASS" : "FAIL", `raw pin with a stale If-Match → HTTP ${stale} (expected 409; adapter refetches and re-sends once)`);
      const noMatch = await statusOf(() =>
        rawA.request("patch", "/api/v1/announcements/{id}/versions/{versionId}/pin", { path: { id: id1, versionId: card1!.versionId }, header: { "Idempotency-Key": crypto.randomUUID() } as never, body: { pinned: false } }),
      );
      say(noMatch >= 400 ? "PASS" : "FAIL", `raw pin without If-Match → HTTP ${noMatch}`);
      const pinDays = await mA.announcements.publish({ workspace: source, title: "x", body: "x", audience: { kind: "workspace", label: "x", memberIds: [] }, pinDays: 7, requireAck: false, scheduleAt: null, clientOpId: crypto.randomUUID() }).then(
        () => "allowed",
        (e: { code?: string }) => e.code ?? "error",
      );
      say(pinDays === "unavailable" ? "PASS" : "FAIL", `timed pin (BL-08) refused by the adapter before any write: ${pinDays}`);

      // ── Permission refusals ──
      await refused("B (member) pins #1", () => sh(mB).pin(id1, card1!.versionId, false), ["forbidden", "not-found"]);
      await refused("B (member) withdraws #2", () => sh(mB).withdraw(id2, card2!.versionId), ["forbidden", "not-found"]);
      await refused("B (member) cancels the schedule of #3", () => sh(mB).cancelSchedule(id3, card3!.versionId), ["forbidden", "not-found"]);
      for (const [label, repo, tag] of [["B", mB, "member"], ["C", mC, "outsider"], ["D", mD, "other-team owner"]] as const) {
        const raw = typedAs<paths>((label === "B" ? B : label === "C" ? C : D).client);
        const status = await statusOf(() =>
          raw.request("post", "/api/v1/announcements/{id}/versions/{versionId}/withdraw", { path: { id: id2, versionId: card2!.versionId }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: {} }),
        );
        say([403, 404].includes(status) ? "PASS" : "FAIL", `raw withdraw by ${label} (${tag}) → HTTP ${status}`);
        void repo;
      }
      for (const [label, repo] of [["C", mC], ["D", mD]] as const) {
        await refused(`${label} lists the team's announcements`, () => repo.announcements.list(team.id, "team"), ["forbidden", "not-found"]);
        await refused(`${label} pins #1`, () => sh(repo).pin(id1, card1!.versionId, true), ["forbidden", "not-found"]);
        await refused(`${label} lists #1 attachments`, () => sh(repo).files.list(id1), ["forbidden", "not-found"]);
        await refused(`${label} creates an attachment on #1`, () => sh(repo).files.create(id1, new File(["hello"], "x.txt", { type: "text/plain" })), ["forbidden", "not-found"]);
      }
      const controlsC = await ok("C (outsider) reads controls", () => sh(mC).controls(team.id, "team").catch((e: unknown) => ({ refused: reasonOf(e) })), (c) => JSON.stringify(c));
      void controlsC;

      // ── ATTACHMENTS on #1 ──
      const txt = new File(["hello announcement"], `sh5-${stamp}.txt`, { type: "text/plain" });
            // PD-04: with MALWARE_SCANNER disabled the Backend refuses file creation itself (403 UNSCANNED_FILES_BLOCKED).
      let created: Awaited<ReturnType<ReturnType<typeof sh>["files"]["create"]>> | undefined;
      try {
        created = await sh(mA).files.create(id1, txt);
        say("INFO", `create accepted (status ${created.status}) — scanner available; continuing the full file journey`);
      } catch (error) {
        say(reasonOf(error).includes("forbidden") ? "POLICY-BLOCKED" : "FAIL", `A creates attachment (txt): refused ${reasonOf(error)} — scanner disabled (UNSCANNED_FILES_BLOCKED); INITIATED/complete/cancel/READY not reachable`);
      }
      const rawFiles = typedAs<paths>(A.client);
      const rawCreate = await (async () => {
        try {
          await rawFiles.request("post", "/api/v1/announcements/{id}/attachments", { path: { id: id1 }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "raw.txt", mimeType: "text/plain", expectedSize: 5 } });
          return 201;
        } catch (error) {
          const e = error as { status?: number; envelope?: unknown; message?: string };
          return `${e.status} ${e.message ?? ""}`;
        }
      })();
      say("INFO", `raw create by manager → ${rawCreate}`);
      const listA0 = await ok("A (manager) lists attachments", () => sh(mA).files.list(id1), (l) => `${l.length} file(s)`);
      const listB0 = await ok("B (member) lists attachments", () => sh(mB).files.list(id1), (l) => `${l.length} file(s)`);
      say(listA0?.length === 0 && listB0?.length === 0 ? "PASS" : "INFO", "no file exists (none could be created)");
      await refused("A detail of an unknown file id", () => sh(mA).files.detail(id1, crypto.randomUUID()), ["not-found"]);
      await refused("B (member) create attachment", () => sh(mB).files.create(id1, txt), ["forbidden", "not-found"]);
      await refused("D (wrong workspace) detail of an unknown file", () => sh(mD).files.detail(id1, crypto.randomUUID()), ["not-found", "forbidden"]);
      const unknownId = crypto.randomUUID();
      const dl = await statusOf(() => rawFiles.request("get", "/api/v1/announcements/{id}/attachments/{attachmentId}/download", { path: { id: id1, attachmentId: unknownId } }));
      say([403, 404].includes(dl) ? "PASS" : "FAIL", `download of a file that does not exist / is not ready → HTTP ${dl} (no bytes, no storage URL)`);
      const comp = await statusOf(() => rawFiles.request("post", "/api/v1/announcements/{id}/attachments/{attachmentId}/complete", { path: { id: id1, attachmentId: unknownId }, body: new Blob(["x"]) }));
      say([403, 404].includes(comp) ? "PASS" : "FAIL", `complete (bytes) of an unknown file → HTTP ${comp}`);
      const canc = await statusOf(() => rawFiles.request("post", "/api/v1/announcements/{id}/attachments/{attachmentId}/cancel", { path: { id: id1, attachmentId: unknownId }, header: { "If-Match": '"1"' }, body: {} }));
      say([403, 404].includes(canc) ? "PASS" : "FAIL", `cancel of an unknown file → HTTP ${canc}`);
      if (created) {
        const fileId = created.id;
        await ok("A detail", () => sh(mA).files.detail(id1, fileId), (f) => `status ${f.status}`);
        try {
          const done = await sh(mA).files.complete(id1, fileId, txt);
          say("FAIL", `complete accepted → ${done.status}`);
        } catch (error) {
          say("POLICY-BLOCKED", `complete refused: ${reasonOf(error)}`);
        }
        await ok("A cancels the INITIATED upload", () => sh(mA).files.cancel(id1, fileId), (f) => `status ${f.status}`);
      }

      // ── Composer publish with a file: the scanner refusal stops the publish; nothing is linked ──
      const op = crypto.randomUUID();
      const before = (await mA.announcements.list(team.id, "team")).length;
      stagedAnnouncementFiles.set(op, [new File(["composer file"], `composer-${stamp}.txt`, { type: "text/plain" })]);
      await refused(
        "A publishes a NEW announcement with a file (composer path)",
        () => mA.announcements.publish({ workspace: source, title: `sh5 files ${stamp}`, body: "with file", audience: { kind: "workspace", label: team.name, memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId: op }),
        ["forbidden"],
      );
      say("INFO", "composer publish with a file stops at file creation (403 UNSCANNED_FILES_BLOCKED); no version created");
      stagedAnnouncementFiles.clear(op);
      const afterCount = (await mA.announcements.list(team.id, "team")).length;
      say(afterCount === before ? "PASS" : "FAIL", `no announcement was created by the refused composer publish (feed ${before} → ${afterCount}); the empty announcement has no version`);
      say("POLICY-BLOCKED", "attachment READY, linked-to-version, member download of READY files: not reachable while MALWARE_SCANNER=disabled (completion refused)");

      // ── WITHDRAW #2 ──
      const feedBeforeB = (await mB.announcements.list(team.id, "team")).map((a) => a.id);
      say(feedBeforeB.includes(id2) ? "PASS" : "FAIL", "member sees #2 before withdrawal");
      await ok("A withdraws #2", () => sh(mA).withdraw(id2, card2!.versionId));
      const feedA = (await mA.announcements.list(team.id, "team")).map((a) => a.id);
      const feedB = (await mB.announcements.list(team.id, "team")).map((a) => a.id);
      say(!feedA.includes(id2) ? "PASS" : "FAIL", "manager feed no longer shows #2");
      say(!feedB.includes(id2) ? "PASS" : "FAIL", "member feed no longer shows #2 (withdrawn disappears for members)");
      const direct = await statusOf(() => typedAs<paths>(B.client).request("get", "/api/v1/announcements/{id}", { path: { id: id2 } }));
      say(direct === 404 ? "PASS" : "INFO", `member direct GET of the withdrawn announcement → HTTP ${direct}`);
      const directVersion = await statusOf(() => typedAs<paths>(B.client).request("get", "/api/v1/announcements/{id}/versions/{versionId}", { path: { id: id2, versionId: card2!.versionId } }));
      say(directVersion === 404 ? "PASS" : "INFO", `member direct GET of the withdrawn version → HTTP ${directVersion}`);
      const asManager = await typedAs<paths>(A.client).request("get", "/api/v1/announcements/{id}/versions/{versionId}", { path: { id: id2, versionId: card2!.versionId } });
      say(asManager.data.state === "WITHDRAWN" && asManager.data.pinned === false ? "PASS" : "FAIL", `manager GET shows state ${asManager.data.state}, pinned ${asManager.data.pinned}`);
      await refused("A withdraws #2 again (not PUBLISHED → 409)", () => sh(mA).withdraw(id2, card2!.versionId), ["invalid"]);
      await refused("A pins the withdrawn version (409)", () => sh(mA).pin(id2, card2!.versionId, true), ["invalid"]);

      // ── SCHEDULE CANCEL #3 ──
      const feedWithSchedule = (await mA.announcements.list(team.id, "team")).find((a) => a.id === id3);
      say(feedWithSchedule?.scheduledFor ? "PASS" : "FAIL", `manager feed shows #3 as scheduled (${feedWithSchedule?.scheduledFor})`);
      await refused("A pins the scheduled DRAFT version (409: not published)", () => sh(mA).pin(id3, card3!.versionId, true), ["invalid"]);
      await refused("A withdraws the scheduled DRAFT version (409)", () => sh(mA).withdraw(id3, card3!.versionId), ["invalid"]);
      await ok("A cancels the scheduled publication of #3", () => sh(mA).cancelSchedule(id3, card3!.versionId));
      const feedAfter = (await mA.announcements.list(team.id, "team")).map((a) => a.id);
      say(!feedAfter.includes(id3) ? "PASS" : "FAIL", "#3 no longer listed as scheduled after cancel");
      await refused("A cancels the schedule again (409)", () => sh(mA).cancelSchedule(id3, card3!.versionId), ["invalid"]);
      const sched = await typedAs<paths>(A.client).request("get", "/api/v1/announcements/{id}/versions/{versionId}/schedule", { path: { id: id3, versionId: card3!.versionId } });
      say(sched.data?.status === "CANCELED" ? "PASS" : "FAIL", `schedule status ${sched.data?.status}`);
      const ctrlAfter = await sh(mA).controls(team.id, "team");
      say(ctrlAfter.cards[id1]?.pinned === true && !ctrlAfter.cards[id2] && !ctrlAfter.cards[id3] ? "PASS" : "FAIL", `controls afterwards: ${JSON.stringify(Object.keys(ctrlAfter.cards))}, #1 pinned ${ctrlAfter.cards[id1]?.pinned}`);
      // cleanup: unpin #1 and withdraw it (test-owned)
      await ok("cleanup: A withdraws #1", () => sh(mA).withdraw(id1, card1!.versionId));
      void other;
      expect(lines.some((l) => l.startsWith("FAIL"))).toBe(false);
    } finally {
      const text = `SH-5 LIVE REPORT (${new Date().toISOString()})\n${lines.join("\n")}\n`;
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, text);
      console.log(text);
      A.end();
    }
  });
});

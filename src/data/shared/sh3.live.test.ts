import { readFileSync, writeFileSync } from "node:fs";
import { describe, it, vi } from "vitest";
import { typedAs, type ApiClient } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { createApiMessaging } from "../api/api-messaging-repository";
import { liveConfigured, liveSession } from "../api/live-support";

/*
 * P08 SH-3 live journey (scratch Backend) through the REAL adapters the UI uses (repo.shared.sh3, repo.messages.*):
 * member role change, threads + media threads, attachment creation, receipt settings + details, per-conversation and
 * global notification settings, notice delivery records. Accounts: P08_ACCOUNTS = { accounts: [A,B,C,D] }.
 *  A = group creator / admin, B = member, C = member that is later removed, D = outsider.
 * Lines: PASS / FAIL / INFO / POLICY-BLOCKED. Report: LIVE_REPORT.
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
  const e = error as { status?: number; code?: string; message?: string };
  return `${e.status ?? e.code ?? ""} ${e.message ?? String(error)}`.trim();
};
async function ok<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    say("PASS", `${step}${info ? ` — ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    say("FAIL", `${step} — ${reasonOf(error)}`);
    return undefined;
  }
}
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` — ${detail}` : ""}`);
/** HTTP status (raw client) or the adapter's error code. */
async function statusOf(run: () => Promise<unknown>): Promise<number | string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    const e = error as { status?: number; code?: string };
    return e.status ?? e.code ?? String(error);
  }
}

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("SH-3 members, threads, attachments, receipts, notifications (live)", () => {
  it("journey with owner / admin / member / outsider / removed / blocked", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC, accD] = accounts!;
    try {
      const A = await liveSession(login(accA!));
      const B = await liveSession(login(accB!));
      const C = await liveSession(login(accC!));
      const D = await liveSession(login(accD!));
      const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: (await who(session.client)).id, name: account.name });
      const [mA, mB, mC, mD] = [await make(A, accA!), await make(B, accB!), await make(C, accC!), await make(D, accD!)];
      const sh = (repo: typeof mA) => {
        if (!repo.shared) throw new Error("no shared repository");
        return repo.shared.sh3;
      };
      const [rA, rB, rC, rD] = [typedAs<paths>(A.client), typedAs<paths>(B.client), typedAs<paths>(C.client), typedAs<paths>(D.client)];
      const stamp = `sh3-${Date.now().toString(36).slice(-5)}`;
      const join = async (repo: typeof mA, group: string) => {
        const invitation = (await repo.conversations.invitations()).find((row) => row.conversationId === group);
        if (invitation) await repo.conversations.respondInvitation(invitation, true);
      };

      // ── fixture ──
      const group = await ok("fixture: A creates a private group with B and C", () => mA.conversations.create({ personIds: [accB!.userId, accC!.userId], name: `${stamp} group`, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (!group) throw new Error("no group");
      await join(mB, group);
      await join(mC, group);
      const roster = await ok("op1 A: members.list (active members with member id + revision)", () => sh(mA).members.list(group), (rows) => rows.map((row) => `${row.name}:${row.role}:r${row.revision}${row.you ? "(me)" : ""}`).join(", "));
      const memberOf = (name: string) => roster?.find((row) => row.name === name);
      const bRow = memberOf(accB!.name);
      const cRow = memberOf(accC!.name);
      const aRow = roster?.find((row) => row.you);
      check("fixture: A, B and C are active members; A is the admin", roster?.length === 3 && aRow?.role === "admin" && bRow?.role === "member" && cRow?.role === "member");
      if (!bRow || !cRow || !aRow) throw new Error("roster incomplete");

      // ── op 1: PATCH members/{memberId} ──
      const promoted = await ok("op1 A: setRole(B → admin) answers with the server's readback", () => sh(mA).members.setRole(group, bRow.memberId, "admin"), (row) => `role=${row.role} revision=${row.revision}`);
      check("op1: B is now an admin on the server (fresh roster)", (await sh(mA).members.list(group)).find((row) => row.memberId === bRow.memberId)?.role === "admin" && promoted?.role === "admin");
      check("op1: the revision advanced by the change", (promoted?.revision ?? 0) === bRow.revision + 1, `${bRow.revision} → ${promoted?.revision}`);
      const demoted = await ok("op1 A: setRole(B → member) again (demote another admin)", () => sh(mA).members.setRole(group, bRow.memberId, "member"), (row) => `role=${row.role}`);
      check("op1: A demoted B back to member", demoted?.role === "member");
      check("op1 C (plain member): setRole refused 403", (await statusOf(() => rC.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: group, memberId: bRow.memberId }, header: { "If-Match": `"${bRow.revision + 2}"` }, body: { role: "ADMIN" } }))) === 403);
      check("op1 C through the adapter: forbidden", (await statusOf(() => sh(mC).members.setRole(group, bRow.memberId, "admin"))) === "forbidden");
      check("op1 D (outsider): refused 404", (await statusOf(() => rD.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: group, memberId: bRow.memberId }, header: { "If-Match": '"1"' }, body: { role: "ADMIN" } }))) === 404);
      check("op1 D through the adapter: not-found", (await statusOf(() => sh(mD).members.setRole(group, bRow.memberId, "admin"))) === "not-found");
      const staleRevision = await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: group, memberId: bRow.memberId }, header: { "If-Match": '"1"' }, body: { role: "ADMIN" } }));
      check("op1 stale If-Match is refused 409", staleRevision === 409, `status ${staleRevision}`);
      const noMatch = await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: group, memberId: bRow.memberId }, body: { role: "ADMIN" } } as never));
      check("op1 missing If-Match is refused (400/428)", noMatch === 400 || noMatch === 428, `status ${noMatch}`);
      check("op1 role OWNER is refused by the contract (400/422)", [400, 422].includes(Number(await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: group, memberId: bRow.memberId }, header: { "If-Match": '"1"' }, body: { role: "OWNER" } as never })))));
      const wrongConversation = await mA.conversations.create({ personIds: [accB!.userId], name: `${stamp} other`, clientOpId: crypto.randomUUID() });
      check("op1 member id of group 1 used on group 2 is not found", (await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: wrongConversation, memberId: bRow.memberId }, header: { "If-Match": '"1"' }, body: { role: "ADMIN" } }))) === 404);
      // DM: roles do not exist (server: PRIVATE_GROUP only)
      const dm = await mA.conversations.create({ personIds: [accB!.userId], clientOpId: crypto.randomUUID() });
      await join(mB, dm);
      const dmRoster = await sh(mA).members.list(dm).catch(() => []);
      const dmB = dmRoster.find((row) => row.name === accB!.name);
      if (dmB) say("INFO", `op1 DM: role change on a direct conversation → ${await statusOf(() => sh(mA).members.setRole(dm, dmB.memberId, "admin"))} (server allows PRIVATE_GROUP only)`);
      // sole admin demoting itself: what does the server do? (UI never offers it; recorded for the report)
      const solo = await mA.conversations.create({ personIds: [accB!.userId], name: `${stamp} solo`, clientOpId: crypto.randomUUID() });
      await join(mB, solo);
      const soloRoster = await sh(mA).members.list(solo);
      const soloMe = soloRoster.find((row) => row.you);
      if (soloMe) {
        const result = await statusOf(() => sh(mA).members.setRole(solo, soloMe.memberId, "member"));
        say("INFO", `op1 sole admin demotes itself → ${result} (server has no last-admin rule: the group becomes read-only; the UI never offers a role change on my own row)`);
        say("INFO", `op1 group writable after self-demotion: ${await mA.conversations.get(solo).then((c) => (c.access === "member" ? String(c.canPost) : c.access))}`);
      }

      // ── op 6/5: receipts ──
      const mine = await mA.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} receipts probe` });
      const off = await ok("op6 A: receipts.detail while A does not share", () => sh(mA).receipts.detail(group, mine.id), (d) => JSON.stringify(d));
      check("op6: not sharing → no counts at all (nothing invented)", off?.sharing === false && off.deliveredCount === null && off.readCount === null);
      const pref0 = await ok("op5 A: receipts.preference (fresh)", () => sh(mA).receipts.preference(group), (p) => `share=${p.shareReceipts} r${p.revision}`);
      const on = await ok("op5 A: setSharing(true) → readback", () => sh(mA).receipts.setSharing(group, true), (p) => `share=${p.shareReceipts} r${p.revision}`);
      check("op5: the saved preference is the server's (true, revision advanced)", on?.shareReceipts === true && (on.revision ?? 0) > (pref0?.revision ?? 0));
      const none = await sh(mA).receipts.detail(group, mine.id);
      check("op6: sharing on, nobody else shares yet → counts 0/0 (others are not counted)", none.sharing && none.deliveredCount === 0 && none.readCount === 0, JSON.stringify(none));
      await sh(mB).receipts.setSharing(group, true);
      await mB.messages.page(group);
      await mB.conversations.markRead(group);
      const counted = await sh(mA).receipts.detail(group, mine.id);
      say("INFO", `op6 after B shares + reads: ${JSON.stringify(counted)} (C has not shared: not counted; nobody is named)`);
      check("op6: B is counted, C is not (counts only, no names)", counted.deliveredCount === 1 && counted.readCount === 1);
      check("op6 B (not the sender): refused 403", (await statusOf(() => sh(mB).receipts.detail(group, mine.id))) === "forbidden");
      check("op6 D (outsider): refused", ["not-found", "forbidden"].includes(String(await statusOf(() => sh(mD).receipts.detail(group, mine.id)))));
      check("op6 wrong conversation: message of group 1 under group 2 → 404", (await statusOf(() => rA.request("get", "/api/v1/conversations/{id}/messages/{messageId}/receipts", { path: { id: wrongConversation, messageId: mine.id } }))) === 404);
      check("op5 stale If-Match on receipt-settings is refused 409", (await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/receipt-settings", { path: { id: group }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { shareReceipts: false } }))) === 409);
      check("op5 D (outsider): refused 404", (await statusOf(() => sh(mD).receipts.setSharing(group, true))) === "not-found");
      // DM with a block
      const dmMsg = await mA.messages.send(dm, { clientOpId: crypto.randomUUID(), body: `${stamp} dm probe` });
      say("INFO", `op5 A shares receipts in the DM → ${await statusOf(() => sh(mA).receipts.setSharing(dm, true))}`);
      await mB.conversations.get(dm);
      say("INFO", `op5 B shares receipts in the DM → ${await statusOf(() => sh(mB).receipts.setSharing(dm, true))}`);
      say("INFO", `op6 DM detail before block: ${JSON.stringify(await sh(mA).receipts.detail(dm, dmMsg.id).catch((e) => reasonOf(e)))}`);
      const bActor = (await mA.conversations.participants(dm)).find((p) => p.name === accB!.name)?.id ?? accB!.userId;
      await mA.settings.block(bActor).catch((e) => say("INFO", `block B → ${reasonOf(e)}`));
      say("INFO", `blocked: A detail of the DM message → ${JSON.stringify(await sh(mA).receipts.detail(dm, dmMsg.id).catch((e) => reasonOf(e)))} (block hides counts)`);
      say("INFO", `blocked: B (blocked by A) setSharing in the DM → ${await statusOf(() => sh(mB).receipts.setSharing(dm, false))}`);
      say("INFO", `blocked: B notification settings read in the DM → ${await statusOf(() => sh(mB).notifications.conversation(dm))}`);
      await mA.settings.unblock(bActor).catch(() => undefined);

      // ── op 7: per-conversation notification settings ──
      const n0 = await ok("op7 A: notifications.conversation (default)", () => sh(mA).notifications.conversation(group), (s) => JSON.stringify(s));
      check("op7: defaults are ALL / no quiet interval", n0?.mode === "all" && n0.quietStart === null && n0.quietEnd === null && n0.mentionQuiet === false);
      const n1 = await ok("op7 A: setConversation(mentions, quiet 22:00–07:00, mentionQuiet) → readback", () => sh(mA).notifications.setConversation(group, { mode: "mentions", quietStart: "22:00", quietEnd: "07:00", mentionQuiet: true }), (s) => JSON.stringify(s));
      check("op7: readback equals what the server holds (fresh read)", JSON.stringify(await sh(mA).notifications.conversation(group)) === JSON.stringify(n1));
      check("op7: the 'mute' control (existing) and the new mode agree: muted → mode muted", await (async () => {
        await mA.conversations.mute(group, true);
        const muted = (await sh(mA).notifications.conversation(group)).mode === "muted";
        await mA.conversations.mute(group, false);
        return muted;
      })());
      const currentRevision = (await sh(mA).notifications.conversation(group)).revision;
      check("op7 only one quiet end is refused (400/422)", [400, 422].includes(Number(await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/notification-settings", { path: { id: group }, header: { "If-Match": `"${currentRevision}"`, "Idempotency-Key": crypto.randomUUID() }, body: { mode: "ALL", quietStart: "22:00", quietEnd: null, mentionQuiet: false } })))));
      check("op7 stale If-Match is refused 409", (await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/notification-settings", { path: { id: group }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { mode: "ALL", quietStart: null, quietEnd: null, mentionQuiet: false } }))) === 409);
      check("op7 D (outsider): not found", (await statusOf(() => sh(mD).notifications.setConversation(group, { mode: "all", quietStart: null, quietEnd: null, mentionQuiet: false }))) === "not-found");
      await sh(mA).notifications.setConversation(group, { mode: "all", quietStart: null, quietEnd: null, mentionQuiet: false });

      // ── op 8/9: global messaging notification settings ──
      const g0 = await ok("op8 A: notifications.global", () => sh(mA).notifications.global(), (s) => JSON.stringify(s));
      check("op8: PUSH_MODE=disabled is reported as serverAvailable=false and consent off", g0?.serverAvailable === false && g0.enabled === false);
      const enable = await statusOf(() => sh(mA).notifications.setGlobal(true));
      check("op9: enabling while push is unavailable is refused with its reason (unavailable)", enable === "unavailable", `result ${enable}`);
      check("op9 raw: the refusal is 400 PUSH_UNAVAILABLE", (await statusOf(() => rA.request("patch", "/api/v1/messaging-notifications/settings", { header: { "If-Match": `"${g0?.revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: { enabled: true } }))) === 400);
      const g1 = await ok("op9 A: setGlobal(false) → readback", () => sh(mA).notifications.setGlobal(false), (s) => JSON.stringify(s));
      check("op9: saved state is the server's (still off, revision advanced)", g1?.enabled === false && (g1.revision ?? 0) > (g0?.revision ?? 0));
      check("op9 stale If-Match is refused 409", (await statusOf(() => rA.request("patch", "/api/v1/messaging-notifications/settings", { header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { enabled: false } }))) === 409);
      check("op9 missing If-Match is refused (400/428)", [400, 428].includes(Number(await statusOf(() => rA.request("patch", "/api/v1/messaging-notifications/settings", { header: { "Idempotency-Key": crypto.randomUUID() }, body: { enabled: false } } as never)))));
      const gB = await sh(mB).notifications.global();
      check("op8: B's settings are B's own (independent revision/state)", gB.enabled === false);

      // ── op 10: delivery records ──
      await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} for notices` });
      await sleep(1_500);
      const noticesA = await ok("fixture: A's messaging notices", () => mA.conversations.notices(), (rows) => `${rows.length} notice(s)`);
      const noticesB = await ok("fixture: B's messaging notices (invitation notices)", () => mB.conversations.notices(), (rows) => `${rows.length} notice(s)`);
      const noticesC = await ok("fixture: C's messaging notices", () => mC.conversations.notices(), (rows) => `${rows.length} notice(s)`);
      const notice = noticesA?.find((row) => row.conversationId === group);
      const foreign = noticesB?.[0] ?? noticesC?.[0];
      if (!notice) say("INFO", "op10: A has no notice for the group message (the notice worker publishes none while push is disabled)");
      if (!notice && noticesB?.[0]) {
        const records = await ok("op10 B: deliveries of B's own notice", () => sh(mB).notifications.deliveries(noticesB[0]!.id), (rows) => `${rows.length} record(s): ${rows.map((r) => `${r.state}/${r.attempts}/${r.code ?? "-"}`).join(", ") || "none"}`);
        check("op10: a served list (possibly empty) is returned for an own notice", Array.isArray(records));
        check("op10 A reading B's notice: refused 404", (await statusOf(() => sh(mA).notifications.deliveries(noticesB[0]!.id))) === "not-found");
        check("op10 D (outsider) reading B's notice: refused 404", (await statusOf(() => sh(mD).notifications.deliveries(noticesB[0]!.id))) === "not-found");
      } else if (!notice) say("INFO", "op10: no notice of any fixture user exists, own-notice read not exercisable; only the refusals below ran");
      void foreign;
      if (notice) {
        const records = await ok("op10 A: deliveries of A's own notice", () => sh(mA).notifications.deliveries(notice.id), (rows) => `${rows.length} record(s): ${rows.map((r) => `${r.state}/${r.attempts}/${r.code ?? "-"}`).join(", ") || "none"}`);
        say("INFO", `op10: server returned ${records?.length ?? "?"} delivery record(s) for a notice created with push unavailable; the UI shows exactly these (or the honest empty state)`);
        check("op10 B reading A's notice: refused 404", (await statusOf(() => sh(mB).notifications.deliveries(notice.id))) === "not-found");
        check("op10 D (outsider) reading A's notice: refused 404", (await statusOf(() => sh(mD).notifications.deliveries(notice.id))) === "not-found");
      }
      check("op10 unknown notice id: 404", (await statusOf(() => sh(mA).notifications.deliveries(crypto.randomUUID()))) === "not-found");
      check("op10 malformed notice id: 400", (await statusOf(() => rA.request("get", "/api/v1/messaging-notifications/{noticeId}/deliveries", { path: { noticeId: "not-a-uuid" } }))) === 400);

      // ── op 2 / 4: threads and media threads ──
      const parent = await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} thread parent` });
      const replyIds: string[] = [];
      for (const n of [1, 2, 3]) replyIds.push((await mA.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} reply ${n}`, parentId: parent.id })).id);
      const thread = await ok("op2+4 A: messages.thread (threads + media-threads merged)", () => mA.messages.thread(group, parent.id), (t) => `parent ${t.parent.id.slice(0, 8)}, ${t.replies.length} replies`);
      check("op2: the parent and all replies are there, in order, once each", thread?.parent.id === parent.id && JSON.stringify(thread.replies.map((m) => m.id)) === JSON.stringify(replyIds));
      for (const feed of ["threads", "media-threads"] as const) {
        const first = await (feed === "threads"
          ? rA.request("get", "/api/v1/conversations/{id}/threads/{messageId}", { path: { id: group, messageId: parent.id }, query: { limit: 2 } })
          : rA.request("get", "/api/v1/conversations/{id}/media-threads/{messageId}", { path: { id: group, messageId: parent.id }, query: { limit: 2 } }));
        const second = await (feed === "threads"
          ? rA.request("get", "/api/v1/conversations/{id}/threads/{messageId}", { path: { id: group, messageId: parent.id }, query: { limit: 2, cursor: first.data.nextCursor } })
          : rA.request("get", "/api/v1/conversations/{id}/media-threads/{messageId}", { path: { id: group, messageId: parent.id }, query: { limit: 2, cursor: first.data.nextCursor } }));
        const ids = [...first.data.items, ...second.data.items].map((item) => item.id);
        check(`op${feed === "threads" ? 2 : 4} raw ${feed}: limit=2 pages (${first.data.items.length}+${second.data.items.length}) are continuous, parent first, no duplicates`, first.data.hasMore === true && new Set(ids).size === ids.length && ids[0] === parent.id && ids.slice(1).join() === replyIds.join(), `hasMore=${first.data.hasMore}/${second.data.hasMore}`);
      }
      check("op2 D (outsider): thread refused", ["not-found", "forbidden"].includes(String(await statusOf(() => mD.messages.thread(group, parent.id)))));
      check("op4 D (outsider): media-threads refused 404", (await statusOf(() => rD.request("get", "/api/v1/conversations/{id}/media-threads/{messageId}", { path: { id: group, messageId: parent.id } }))) === 404);
      check("op2 wrong conversation: parent of group 1 under group 2 → 404", (await statusOf(() => rA.request("get", "/api/v1/conversations/{id}/threads/{messageId}", { path: { id: wrongConversation, messageId: parent.id } }))) === 404);
      check("op4 wrong conversation: media-threads → 404", (await statusOf(() => rA.request("get", "/api/v1/conversations/{id}/media-threads/{messageId}", { path: { id: wrongConversation, messageId: parent.id } }))) === 404);
      check("op2 unknown parent: 404", (await statusOf(() => rA.request("get", "/api/v1/conversations/{id}/threads/{messageId}", { path: { id: group, messageId: crypto.randomUUID() } }))) === 404);
      check("op2 malformed cursor: 400", (await statusOf(() => rA.request("get", "/api/v1/conversations/{id}/threads/{messageId}", { path: { id: group, messageId: parent.id }, query: { cursor: "garbage" } }))) === 400);
      await mB.messages.deleteForEveryone(parent.id).catch(() => undefined);
      const tomb = await mA.messages.thread(group, parent.id).catch((e) => reasonOf(e));
      say("INFO", `op2 deleted parent: thread read → ${typeof tomb === "string" ? tomb : `parent state=${tomb.parent.state}, ${tomb.replies.length} replies readable`}`);

      // ── op 3: attachments (scanner disabled: completion is refused by design) ──
      const fileId = crypto.randomUUID();
      let createStatus = "ok" as number | string;
      const created = await (rA.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: fileId, filename: `${stamp}.txt`, expectedSize: 5, sha256: "a".repeat(64), kind: "FILE", mimeType: "text/plain" } })).catch((error: { status?: number }) => {
        createStatus = error.status ?? "error";
        return undefined;
      });
      if (!created) {
        if (createStatus === 403) say("POLICY-BLOCKED", "op3: create refused 403 UNSCANNED_FILES_BLOCKED (MALWARE_SCANNER=disabled, ADR 0068): no INITIATED record can be made locally; create/complete/READY success path cannot be verified");
        else say("FAIL", `op3: create → ${createStatus}`);
      } else {
        say("PASS", `op3 A: POST attachments (create) — status ${created.status}, ${created.data.status}`);
      check("op3: 201 INITIATED record (not READY)", created?.status === 201 && created.data.status === "INITIATED" && created.data.id === fileId);
      const completed = await statusOf(() => rA.request("post", "/api/v1/conversations/{id}/attachments/{attachmentId}/complete", { path: { id: group, attachmentId: fileId }, body: new Blob(["hello"]) }));
      if (completed === 403) say("POLICY-BLOCKED", "op3: completion refused 403 (MALWARE_SCANNER=disabled, PD-04): READY success path cannot be verified locally");
      else say(completed === "ok" ? "INFO" : "FAIL", `op3: completion → ${completed}`);
      const cancelled = await ok("op3 cleanup: POST cancel with If-Match = the created revision", () => rA.request("post", "/api/v1/conversations/{id}/attachments/{attachmentId}/cancel", { path: { id: group, attachmentId: fileId }, header: { "If-Match": `"${created?.data.revision ?? 1}"` }, body: {} }), (r) => `status ${r.data.status}`);
      check("op3: the cancelled record is DELETED, never READY", cancelled?.data.status === "DELETED");
      }
      check("op3 D (outsider): create refused 404", (await statusOf(() => rD.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "x.txt", expectedSize: 5, kind: "FILE", mimeType: "text/plain" } }))) === 404);
      if (createStatus !== 403) check("op3 same Idempotency-Key replays the create (no duplicate)", await (async () => {
        const key = crypto.randomUUID();
        const body = { id: crypto.randomUUID(), filename: `${stamp}-idem.txt`, expectedSize: 4, kind: "FILE" as const, mimeType: "text/plain" as const };
        const one = await rA.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": key }, body });
        const two = await rA.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": key }, body });
        await rA.request("post", "/api/v1/conversations/{id}/attachments/{attachmentId}/cancel", { path: { id: group, attachmentId: one.data.id }, header: { "If-Match": `"${one.data.revision}"` }, body: {} }).catch(() => undefined);
        return one.data.id === two.data.id;
      })());
      const oversize = await statusOf(() => rA.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "big.pdf", expectedSize: 2_000_000_000, kind: "FILE", mimeType: "application/pdf" } }));
      check("op3 an oversize file is refused by the server (413/400/422)", ([400, 413, 422].includes(Number(oversize)) || (createStatus === 403 && oversize === 403)), `status ${oversize}`);
      check("op3 a type outside the contract (image/gif) is refused (400/422, or 403 while files are blocked)", [400, 422, ...(createStatus === 403 ? [403] : [])].includes(Number(await statusOf(() => rA.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "x.gif", expectedSize: 5, kind: "IMAGE", mimeType: "image/gif" } as never })))));
      // the composer path through the adapter: create → complete refused → cancelled → policy error
      const staged = await mA.messages.upload({ name: `${stamp}-ui.txt`, bytes: 5, mime: "text/plain", kind: "file", url: "data:text/plain;base64,aGVsbG8=" });
      const sendResult = await mA.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} with file`, attachments: [staged] }).then(
        () => "sent",
        (e: unknown) => `${(e as { code?: string }).code}:${(e as { message?: string }).message}`,
      );
      if (sendResult === "policy:attachment-blocked") say("POLICY-BLOCKED", "op3 composer path: the server refuses the file (403) → send fails with policy:attachment-blocked; no message was posted");
      else say(sendResult === "sent" ? "INFO" : "FAIL", `op3 composer path → ${sendResult}`);
      const afterBlocked = await mA.messages.page(group);
      check("op3: no file message exists after the refusal", !afterBlocked.items.some((m) => m.attachments.some((a) => a.name === `${stamp}-ui.txt`)));
      check("op3 voice (WAV) decision unchanged: webm voice refused before any request", (await statusOf(() => mA.messages.upload({ name: "v.webm", bytes: 5, mime: "audio/webm", kind: "voice", url: "data:audio/webm;base64,aGVsbG8=" }))) === "invalid");

      // ── removal: C loses access; every SH-3 call is refused ──
      const cActor = (await mA.conversations.participants(group)).find((p) => p.name === accC!.name)?.id ?? accC!.userId;
      await ok("A removes C from the group", () => mA.conversations.removePerson(group, cActor));
      const afterRemoval = await sh(mA).members.list(group);
      check("removed C is no longer an active member", !afterRemoval.some((row) => row.name === accC!.name));
      const removedAttempt = await statusOf(() => rA.request("patch", "/api/v1/conversations/{id}/members/{memberId}", { path: { id: group, memberId: cRow.memberId }, header: { "If-Match": `"${cRow.revision + 1}"` }, body: { role: "ADMIN" } }));
      check("op1 role change on a removed member is refused (409/404)", removedAttempt === 409 || removedAttempt === 404, `status ${removedAttempt}`);
      check("op1 through the adapter: a removed member is not changed (no request)", (await statusOf(() => sh(mA).members.setRole(group, cRow.memberId, "admin"))) === "invalid");
      const cStatus = async (label: string, run: () => Promise<unknown>) => {
        const result = await statusOf(run);
        check(`removed C: ${label} refused`, result === "forbidden" || result === "not-found", `${result}`);
      };
      await cStatus("receipt detail", () => sh(mC).receipts.detail(group, mine.id));
      await cStatus("receipt setting", () => sh(mC).receipts.setSharing(group, true));
      await cStatus("notification settings read", () => sh(mC).notifications.conversation(group));
      await cStatus("notification settings write", () => sh(mC).notifications.setConversation(group, { mode: "all", quietStart: null, quietEnd: null, mentionQuiet: false }));
      await cStatus("thread read", () => mC.messages.thread(group, parent.id));
      check("removed C: attachment create refused", ["forbidden", "not-found"].includes(String(await statusOf(() => rC.request("post", "/api/v1/conversations/{id}/attachments", { path: { id: group }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "x.txt", expectedSize: 5, kind: "FILE", mimeType: "text/plain" } }).catch((e: { status?: number }) => Promise.reject({ code: e.status === 404 ? "not-found" : "forbidden" }))))));
      say("INFO", `removed C: the global messaging settings stay C's own (account-wide): ${await statusOf(() => sh(mC).notifications.global())}`);
      void rB;
    } catch (error) {
      say("FAIL", `journey aborted — ${reasonOf(error)}`);
    } finally {
      vi.unstubAllGlobals();
      const report = `SH-3 LIVE JOURNEY (members, threads, attachments, receipts, notifications, deliveries)\n${lines.join("\n")}\n`;
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
      console.log(report);
    }
  });
});

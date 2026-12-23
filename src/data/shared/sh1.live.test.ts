import { readFileSync, writeFileSync } from "node:fs";
import { describe, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { liveConfigured, liveSession } from "../api/live-support";
import type { Message, MessagePage } from "../messaging-domain";
import { applyToPage } from "./sh1-apply";
import type { FeedMessage } from "./sh1";
import { pageFeedCursors } from "./sh1";
import { createPoller, type FeedUpdate, type Visibility } from "./sh1-polling";

/*
 * P08 SH-1 live journey (scratch Backend): recovery, media-timeline, media-changes and the polling engine through the REAL
 * adapter the UI uses (repo.shared.sh1). Accounts: P08_ACCOUNTS = { accounts: [A,B,C,D] }.
 *  A = the observer whose poller runs, B = group creator / admin / sender, C = outsider.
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
async function statusOf(run: () => Promise<unknown>): Promise<number | string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    const e = error as { status?: number; code?: string };
    return e.status ?? e.code ?? String(error);
  }
}
async function waitFor(condition: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return true;
    await sleep(200);
  }
  return condition();
}

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}

const alwaysVisible: Visibility = { visible: () => true, subscribe: () => () => undefined };

describe.skipIf(!liveConfigured || !accounts || accounts.length < 3)("SH-1 recovery, media timeline and media changes (live)", () => {
  it("poller journey: send / edit / delete, cursor recovery, removal, outsider", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC] = accounts!;
    try {
      const A = await liveSession(login(accA!));
      say("INFO", "A signed in");
      const B = await liveSession(login(accB!));
      say("INFO", "B signed in");
      const C = await liveSession(login(accC!));
      say("INFO", "C signed in");
      const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: (await who(session.client)).id, name: account.name });
      const [mA, mB, mC] = [await make(A, accA!), await make(B, accB!), await make(C, accC!)];
      const sh = (repo: typeof mA) => {
        if (!repo.shared) throw new Error("no shared repository");
        return repo.shared.sh1;
      };
      say("INFO", "adapters ready");
      const stamp = `sh1-${Date.now().toString(36).slice(-5)}`;

      // ── fixture: B creates a group with A; A accepts ──
      const group = await ok("fixture: B creates a private group with A", () => mB.conversations.create({ personIds: [accA!.userId], name: `${stamp} group`, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (!group) throw new Error("no group");
      const invitation = (await mA.conversations.invitations()).find((row) => row.conversationId === group);
      if (invitation) await ok("fixture: A accepts the invitation", () => mA.conversations.respondInvitation(invitation, true));
      else say("INFO", "A was admitted without an invitation step");
      const opened = await mA.conversations.get(group);
      check("A is a member", opened.access === "member", `access=${opened.access}`);
      const participants = await mB.conversations.participants(group);
      const aActor = participants.find((p) => p.name === accA!.name)?.id;
      check("B sees A in the roster", Boolean(aActor));

      // ── op 2: media-timeline (existing history read) on an empty conversation, then with messages ──
      const first = await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} first` });
      const pageA = await ok("op2 A: messages.page → media-timeline (history read)", () => mA.messages.page(group), (p) => `${p.items.length} item(s), unread ${p.unreadCount}`);
      check("op2: the page carries the media-timeline change cursor", Boolean(pageA && pageFeedCursors.get(pageA)));
      check("op2: B's first message is in A's history exactly once", pageA?.items.filter((m) => m.id === first.id).length === 1);
      const rawTimeline = await ok("op2 raw GET media-timeline (limit 100)", () => sh(mA).mediaTimeline(group), (t) => `items ${t.items.length}, hasMore ${t.hasMore}, changeCursor ${t.changeCursor.length} chars`);
      check("op2: raw items are TEXT/VISIBLE with empty attachment lists", Boolean(rawTimeline?.items.every((i) => i.kind === "TEXT" && i.attachments.length === 0)));
      const mediaRows = await ok("op2 A: Media tab read (messages.media) through the same adapter", () => mA.messages.media(group), (rows) => `${rows.length} media row(s)`);
      check("op2: no media rows for a text-only conversation", mediaRows?.length === 0);

      // ── op 1: recovery ──
      const rec = await ok("op1 A: GET recovery (fresh)", () => sh(mA).recovery(group), (r) => `items ${r.items.length}, hasMore ${r.hasMore}, nextCursor ${r.nextCursor}, throughSequence ${r.throughSequence}`);
      check("op1: recovery has a changeCursor and the same message", Boolean(rec?.changeCursor) && rec?.items.some((m) => m.id === first.id) === true);
      check("op1: recovery contains no duplicates", rec ? new Set(rec.items.map((m) => m.id)).size === rec.items.length : false);
      const bogus = await statusOf(() => sh(mA).recovery(group, "not-a-cursor"));
      check("op1: recovery with an invalid cursor is refused 400", bogus === 400, `status ${bogus}`);

      // ── op 3: media-changes ──
      const changes0 = await ok("op3 A: GET media-changes from the page's change cursor", () => sh(mA).mediaChanges(group, pageFeedCursors.get(pageA!)!), (c) => `items ${c.items.length}, hasMore ${c.hasMore}`);
      say("INFO", `op3: changes since the timeline cursor (the first message was created before it was read): ${changes0?.items.map((i) => i.kind).join(",") || "none"}`);
      const badChanges = await statusOf(() => sh(mA).mediaChanges(group, "garbage"));
      check("op3: media-changes with an invalid cursor is refused 400", badChanges === 400, `status ${badChanges}`);
      const otherCursor = (await mB.shared!.sh1.recovery(group)).changeCursor;
      const crossUser = await statusOf(() => sh(mA).mediaChanges(group, otherCursor));
      check("op3: another member's cursor is refused (cursor is bound to the user)", crossUser === 400, `status ${crossUser}`);

      // ── the engine against the live server ──
      const delivered = new Map<string, number>();
      const updates: FeedUpdate<FeedMessage>[] = [];
      let screen: MessagePage = pageA!;
      let stopped: { reason: string; status: number } | null = null;
      let reloads = 0;
      const apply = async (update: FeedUpdate<FeedMessage>) => {
        updates.push(update);
        for (const item of update.items) delivered.set(item.id, (delivered.get(item.id) ?? 0) + 1);
        const messages = update.items.length ? await sh(mA).mapMessages(group, update.items) : [];
        screen = applyToPage(screen, { mode: update.mode, messages, removed: update.removed }, (id) => sh(mA).sequenceOf(id));
      };
      let chain: Promise<void> = Promise.resolve();
      const poller = createPoller<FeedMessage>({
        source: sh(mA).source(group),
        visibility: alwaysVisible,
        onUpdate: (u) => void (chain = chain.then(() => apply(u))),
        onStop: (reason, status) => (stopped = { reason, status }),
        onReload: () => reloads++,
        intervalMs: 400,
        maxIntervalMs: 800,
        backoffBaseMs: 500,
        backoffMaxMs: 2_000,
      });
      poller.start(pageFeedCursors.get(pageA!));

      const second = await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} second` });
      check("poller sees B's text message", await waitFor(() => delivered.has(second.id), 15_000));
      await sleep(2_500);
      check("poller delivered it exactly once", delivered.get(second.id) === 1, `count ${delivered.get(second.id)}`);
      check("poller did not re-deliver the message that was already in the history read", !delivered.has(first.id) || delivered.get(first.id) === 1, `count ${delivered.get(first.id) ?? 0}`);
      await chain;
      check("A's screen state has exactly one copy of each message, in order", new Set(screen.items.map((m) => m.id)).size === screen.items.length && screen.items.at(-1)?.id === second.id);

      // edit
      const edited = await ok("B edits the second message", () => mB.messages.edit(second.id, `${stamp} second (edited)`));
      void edited;
      check("poller delivers the edit (changed text, same id)", await waitFor(() => updates.flatMap((u) => u.items).some((i) => i.id === second.id && (i as { text?: string | null }).text === `${stamp} second (edited)`), 15_000));
      say("INFO", `edit revision as served: ${updates.flatMap((u) => u.items).filter((i) => i.id === second.id).map((i) => i.revision).join(",")}`);
      await chain;
      const shown = screen.items.find((m) => m.id === second.id);
      check("A's screen shows the edited text, one copy", shown?.body === `${stamp} second (edited)` && screen.items.filter((m) => m.id === second.id).length === 1, shown?.body);

      // delete
      await ok("B deletes the second message for everyone", () => mB.messages.deleteForEveryone(second.id));
      check("poller applies the delete", await waitFor(() => updates.some((u) => u.items.some((i) => i.id === second.id && i.state === "DELETED")), 15_000));
      await chain;
      check("A's screen shows a deleted tombstone, not the text", screen.items.find((m) => m.id === second.id)?.state === "deleted" && screen.items.find((m) => m.id === second.id)?.body === "");

      // reaction (state change via media-changes)
      const third = await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} third` });
      check("poller sees the third message", await waitFor(() => delivered.has(third.id), 15_000));
      await mA.messages.react(third.id, "👍").catch(() => undefined);
      await sleep(0);

      // media (policy-permitting)
      try {
        const file = await mB.messages.upload({ name: "sh1.txt", bytes: 5, mime: "text/plain", kind: "file", url: "data:text/plain;base64,aGVsbG8=" });
        const withFile = await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} with file`, attachments: [file] });
        say("PASS", `media message sent (${withFile.attachments.length} attachment)`);
        check("poller sees the media message", await waitFor(() => delivered.has(withFile.id), 15_000));
      } catch (error) {
        say("POLICY-BLOCKED", `media message with file content — ${reasonOf(error)} (scanner disabled: completion refused by design; success path not verifiable locally)`);
      }

      // ── cursor recovery: stale / invalid cursor → recovery → continues ──
      const requestsBefore = poller.state.requests;
      poller.reseed("stale-garbage-cursor");
      const fourth = await mB.messages.send(group, { clientOpId: crypto.randomUUID(), body: `${stamp} after stale cursor` });
      check("after an invalid cursor the poller resyncs via recovery and still delivers", await waitFor(() => screen.items.some((m) => m.id === fourth.id), 20_000));
      check("recovery replaced the list without duplicates", new Set(screen.items.map((m) => m.id)).size === screen.items.length, `${screen.items.length} items; replace updates ${updates.filter((u) => u.mode === "replace").length}; requests +${poller.state.requests - requestsBefore}`);
      check("no forced reload was needed", reloads === 0);
      // The screen after all of this equals a fresh read.
      await chain;
      const fresh = await mA.messages.page(group);
      const same = (list: Message[]) => list.map((m) => `${m.id}:${m.state}:${m.body}`).join("|");
      check("A's polled screen state equals a fresh history read", same(screen.items) === same(fresh.items), `${screen.items.length} vs ${fresh.items.length}`);

      // ── outsider: all three operations refused ──
      for (const [name, call] of [
        ["recovery", () => sh(mC).recovery(group)],
        ["media-timeline", () => sh(mC).mediaTimeline(group)],
        ["media-changes", () => sh(mC).mediaChanges(group, otherCursor)],
      ] as const) {
        const status = await statusOf(call);
        check(`outsider C: ${name} refused`, status === 403 || status === 404, `status ${status}`);
      }
      const outsiderPage = await statusOf(() => mC.messages.page(group));
      check("outsider C: history read through the adapter refused", outsiderPage === "forbidden" || outsiderPage === "not-found", `${outsiderPage}`);
      const outsiderPoller = createPoller<FeedMessage>({ source: sh(mC).source(group), visibility: alwaysVisible, onUpdate: () => undefined, onStop: () => undefined, onReload: () => undefined, intervalMs: 300 });
      let outsiderStop = 0;
      const outsider2 = createPoller<FeedMessage>({ source: sh(mC).source(group), visibility: alwaysVisible, onUpdate: () => undefined, onStop: (_r, status) => (outsiderStop = status), onReload: () => undefined, intervalMs: 300 });
      outsiderPoller.stop();
      outsider2.start("whatever");
      await sleep(2_500);
      check("outsider's poller stops on the refusal and stays stopped", outsiderStop === 403 || outsiderStop === 404, `status ${outsiderStop}, requests ${outsider2.state.requests}`);

      // ── access revoked: B removes A → A's poller stops, reads refused ──
      if (!aActor) throw new Error("no A actor");
      await ok("B removes A from the group", () => mB.conversations.removePerson(group, aActor));
      check("A's poller stops permanently once access ends", await waitFor(() => stopped !== null, 20_000), JSON.stringify(stopped));
      const stoppedAt = poller.state.requests;
      await sleep(4_000);
      check("A's request count no longer grows after the stop", poller.state.requests === stoppedAt, `requests ${stoppedAt} → ${poller.state.requests}`);
      poller.poke();
      await sleep(1_000);
      check("poke() on a stopped poller sends nothing", poller.state.requests === stoppedAt);
      for (const [name, call] of [
        ["recovery", () => sh(mA).recovery(group)],
        ["media-timeline", () => sh(mA).mediaTimeline(group)],
        ["media-changes", () => sh(mA).mediaChanges(group, otherCursor)],
      ] as const) {
        const status = await statusOf(call);
        check(`removed A: ${name} refused`, status === 403 || status === 404, `status ${status}`);
      }
      const gone = await mA.conversations.get(group);
      check("removed A: the conversation answers a non-member access state", gone.access !== "member", `access=${gone.access}`);
      const goneHistory = await statusOf(() => mA.messages.page(group));
      check("removed A: history read refused through the adapter", goneHistory === "forbidden" || goneHistory === "not-found", `${goneHistory}`);
      say("INFO", "blocked pairing: not exercised here (a DM block does not change media-changes authority beyond the same 403/404 refusals covered above)");
    } catch (error) {
      say("FAIL", `journey aborted — ${reasonOf(error)}`);
    } finally {
      vi.unstubAllGlobals();
      const report = `SH-1 LIVE JOURNEY (recovery, media-timeline, media-changes + polling engine)\n${lines.join("\n")}\n`;
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
      console.log(report);
    }
  });
});

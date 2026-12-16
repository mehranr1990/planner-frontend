import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { SocialError, type SocialRepository } from "../social-repositories";
import type { ExpenseScope } from "../social-domain";
import { createApiSocial } from "./api-social-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated two-account check of the Social workspace and the SO-01…SO-04 corrections (social-workspace-audit.md).
 * A = API_LIVE_EMAIL (group Owner), B = API_LIVE_EMAIL_2 (Member, then Admin, then Member, then leaves).
 * Runs the Client source adapters against the configured origin; it is not the deployed web Client.
 * Results: PASS · FAIL · EXPECTED REFUSAL (an authorization refusal the UI relies on) · SKIPPED. Any FAIL, an
 * unexpected success of a refusal, or a SKIPPED participation / financial step fails the test.
 * A throw-away group, activity, expense, settlement, loan and challenge are created; the group is deleted
 * at the end (recoverable deletion). LIVE_REPORT=<file> keeps the step log.
 */

const second = process.env.API_LIVE_EMAIL_2 && process.env.API_LIVE_PASSWORD_2 ? { email: process.env.API_LIVE_EMAIL_2, password: process.env.API_LIVE_PASSWORD_2 } : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const detail = (error: unknown) =>
  error instanceof SocialError ? `${error.code}${error.reason ? ` ${error.reason}` : ""}` : error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : String(error);
const fail = (step: string, why: string) => {
  log.push({ step, result: `FAIL ${why}` });
  failures.push(`${step}: ${why}`);
};
async function must<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    log.push({ step, result: `PASS${info ? ` ${info(value)}` : ""}` });
    return value;
  } catch (error) {
    fail(step, detail(error));
    return undefined;
  }
}
async function refused(step: string, run: () => Promise<unknown>, codes = ["forbidden", "not-found"], reason?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const code = error instanceof SocialError ? error.code : "?";
    const why = error instanceof SocialError ? error.reason : null;
    if (codes.includes(code) && (!reason || why === reason)) log.push({ step, result: `EXPECTED REFUSAL ${detail(error)}` });
    else fail(step, `unexpected ${detail(error)}`);
  }
}
/** A workflow that could not run: never counted as verified. */
const skipped = (step: string, why: string) => fail(step, `SKIPPED ${why}`);
const check = (step: string, ok: boolean, info = "") => (ok ? log.push({ step, result: `PASS${info ? ` ${info}` : ""}` }) : fail(step, info || "check failed"));
const size = (value: unknown) => (Array.isArray(value) ? `(${value.length})` : "");

async function userOf(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: "/api/v1/auth/get-session") => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}

/** Every read a group screen makes for a current member (Overview, Activities, Expenses, Balances, Lending, Challenges, Settings › Leave). */
async function groupScreens(label: string, R: SocialRepository, gid: string) {
  const scope: ExpenseScope = { kind: "group", id: gid };
  await must(`${label}: directory lists the group`, async () => {
    if (!(await R.groups.directory()).groups.some((g) => g.id === gid)) throw new Error("not listed");
  });
  await must(`${label}: events`, () => R.groups.events(gid), size);
  await must(`${label}: activities`, () => R.activities.mine("all", gid), size);
  await must(`${label}: expenses`, () => R.expenses.list(scope), size);
  await must(`${label}: balance (screen view)`, () => R.balances.forScope(scope), (b) => `everyone=${b.everyone ? b.everyone.length : "no"}`);
  await must(`${label}: settlements`, () => R.settlements.list(scope), size);
  await must(`${label}: loans`, () => R.lending.loans(gid), size);
  await must(`${label}: group things`, () => R.lending.groupThings(gid), size);
  await must(`${label}: lost & found`, () => R.lostFound.list(gid), size);
  await must(`${label}: challenges`, () => R.challenges.list(gid), size);
  await must(`${label}: exit check`, () => R.exit.check(gid));
  await must(`${label}: needs-you`, () => R.inbox.list(), size);
  await must(`${label}: notices`, () => R.notices.list(), size);
}

describe.skipIf(!liveConfigured || !second)("Social roles (live, two accounts)", () => {
  it("connection, group roles, activity, poll, expense, settlement, loan, challenge, leave", { timeout: 900_000 }, async () => {
    const a = await liveSession();
    const b = await liveSession(second!);
    const suffix = Date.now().toString(36);
    const today = a.today;
    const userA = await userOf(a.client);
    const A = createApiSocial(a.client, userA);
    const userB = await userOf(b.client);
    const B = createApiSocial(b.client, userB);
    let gid: string | undefined;
    // SO-05 (open): no UI sets `discoverable` (default false), so the probe opts B in through the contract and restores it.
    type Privacy = { discoverable: boolean; allowFriendRequests: boolean; revision: number };
    const privacyB = b.client as unknown as { request: (m: "get" | "patch", p: "/api/v1/social/privacy", init?: object) => Promise<{ data: Privacy }> };
    const before = (await privacyB.request("get", "/api/v1/social/privacy")).data;
    const setPrivacy = async (value: Pick<Privacy, "discoverable" | "allowFriendRequests">) => {
      const { revision } = (await privacyB.request("get", "/api/v1/social/privacy")).data;
      await privacyB.request("patch", "/api/v1/social/privacy", { header: { "If-Match": `"${revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: value });
    };
    if (!before.discoverable || !before.allowFriendRequests) await must("setup (SO-05, no UI): B opts in to discovery via the contract", () => setPrivacy({ discoverable: true, allowFriendRequests: true }));
    try {
      // Connection request and acceptance (or an existing connection).
      const connected = async () => (await A.connections.list()).find((c) => c.person.name === userB.name)?.person;
      if (!(await connected())) {
        await must("A: connection request to B", () => A.connections.request(second!.email, ""));
        const incoming = (await B.connections.requests()).find((r) => r.direction === "incoming" && r.person.name === userA.name);
        if (incoming) await must("B: accept connection", () => B.connections.accept(incoming.id));
        else fail("B: incoming request listed", `missing; A=${JSON.stringify(userA.name)} B=${JSON.stringify(userB.name)} B requests=${JSON.stringify((await B.connections.requests()).map((r) => [r.direction, r.person.name]))} A requests=${JSON.stringify((await A.connections.requests()).map((r) => [r.direction, r.person.name]))} A connections=${JSON.stringify((await A.connections.list()).map((c) => c.person.name))} B privacy=${await B.connections.privacy()}`);
      } else log.push({ step: "connection A–B", result: "PASS already connected" });
      const bPerson = await must("A: B in connections", async () => (await connected()) ?? Promise.reject(new Error("missing")));
      if (!bPerson) throw new Error("B not in A's connections");
      await must("B: privacy read", () => B.connections.privacy());
      await must("B: circles", () => B.circles.list(), size);

      // Group create (retention catalog) + invitation (pending list, fresh proof) + acceptance.
      gid = await must("A: create group", () => A.groups.create({ name: `Live SO ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", visibility: "private", inviteIds: [], clientOpId: `so-${suffix}` }));
      if (!gid) throw new Error("no group");
      await must("A: invite B", () => A.invitations.send(gid!, [bPerson.id]), size);
      const pending = (await B.invitations.pending()).items.find((i) => i.groupId === gid);
      if (pending) await must("B: accept invitation (pending list)", () => B.invitations.answerPending(pending, true));
      else fail("B: invitation listed", "missing");

      // Member.
      const asMember = await must("member: access", () => B.groups.access(gid!), (x) => (x.kind === "member" ? `role=${x.group.myRole}` : x.kind));
      if (asMember?.kind === "member") {
        const c = asMember.group.capabilities;
        check("member: no admin controls", !c.invite && !c.decideJoins && !c.changeRoles && !c.removeMembers && !c.editSettings && !c.approveExpenses && !c.seeAllBalances && !c.deleteGroup);
      }
      await groupScreens("member", B, gid);
      await refused("member: join requests (UI hides)", () => B.groups.joinRequests(gid!));
      if (asMember?.kind === "member") check("SO-03 member: no New challenge (settings.manage)", !asMember.group.capabilities.editSettings);
      await refused("SO-03 member: server refuses a group challenge", () => B.challenges.create(gid!, { title: `Member ch ${suffix}`, unit: "km", target: 10, endDay: today }), ["forbidden"]);

      // Admin, then back to Member.
      const ownerView = await must("owner: access", () => A.groups.access(gid!));
      const bActor = ownerView?.kind === "member" ? ownerView.group.members.find((m) => !m.isSelf)?.person.id : undefined;
      if (bActor && (await must("owner: make B admin", () => A.groups.setRole(gid!, bActor, "admin").then(() => true)))) {
        const asAdmin = await must("admin: access", () => B.groups.access(gid!), (x) => (x.kind === "member" ? `role=${x.group.myRole}` : x.kind));
        if (asAdmin?.kind === "member") check("admin: invite, settings (SO-03 New challenge), approve, all balances", asAdmin.group.capabilities.invite && asAdmin.group.capabilities.editSettings && asAdmin.group.capabilities.approveExpenses && !asAdmin.group.capabilities.deleteGroup);
        await must("SO-04 admin: whole-scope balance", () => B.balances.forScope({ kind: "group", id: gid! }), (x) => `everyone=${x.everyone?.length ?? "no"}`).then((x) => x && check("SO-04 admin: everyone shown", x.everyone !== null));
        await must("admin: join requests", () => B.groups.joinRequests(gid!), size);
        await groupScreens("admin", B, gid);
        await must("owner: make B member", () => A.groups.setRole(gid!, bActor, "member").then(() => true));
      } else fail("owner: B's seat", "not found");
      await groupScreens("owner", A, gid);

      // Activity: a member who is not a participant lists it, cannot open it until joined.
      const aid = await must("A: create group activity", () =>
        A.activities.create({ title: `Live act ${suffix}`, template: "gathering", groupId: gid!, startDay: today, endDay: today, startTime: "23:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", guestIds: [], withPoll: false, clientOpId: `act-${suffix}` }),
      );
      if (aid) {
        await must("SO-01 member: activity listed as joinable", async () => {
          const row = (await B.activities.mine("all", gid)).find((x) => x.id === aid);
          if (!row?.joinable) throw new Error(row ? "not joinable" : "not listed");
        });
        await refused("SO-01 member: open before joining (UI confirms Join from the group list)", () => B.activities.get(aid), ["forbidden"]);
        await must("SO-01 member: explicit join", () => B.activityAdmin.join(aid));
        await refused("SO-01 member: a second join is not a duplicate participation", () => B.activityAdmin.join(aid), ["conflict"]);
        await must("SO-01 member: no longer joinable", async () => {
          if ((await B.activities.mine("all", gid)).find((x) => x.id === aid)?.joinable !== false) throw new Error("still joinable");
        });
        await must("member: open activity", () => B.activities.get(aid), (x) => `rsvp=${x.myRsvp}`);
        await must("member: RSVP going", () => B.activities.rsvp(aid, "going"));
        const pollId: string | undefined = await must("A: create poll", () => A.activityAdmin.createPoll(aid, { kind: "general", question: "Where?", multiple: false, options: [{ label: "X" }, { label: "Y" }] }));
        if (pollId) {
          const detailB = await must("member: activity lists poll", () => B.activities.get(aid), (x) => `polls=${x.pollIds.length}`);
          const poll = detailB ? await must("member: poll", () => B.polls.get(pollId)) : undefined;
          if (poll) await must("member: vote", () => B.polls.vote(pollId, { [poll.options[0]!.id]: "yes" }));
          await must("owner: poll counts", () => A.polls.get(pollId), (p) => `respondents=${p.respondents}`);
        } else skipped("poll", "no poll");
        await must("member: calendar projection", () => B.activities.projections(today, today), size);
      } else skipped("activity participation, poll", "no activity");

      // Expense: member proposes, owner approves (cold detail first), balances, settlement.
      const scope: ExpenseScope = { kind: "group", id: gid };
      const people = await must("member: expense participants", () => B.expenses.participants(scope), size);
      const meB = people?.find((p) => p.id === "me") ?? people?.[0];
      let eid: string | undefined;
      if (people && meB)
        eid = await must("member: propose expense 1001 minor", () =>
          B.expenses.propose({ scope, activityId: null, title: `Live exp ${suffix}`, amount: 1001, payerId: meB.id, day: today, split: { method: "equal", participants: people.map((p) => p.id) }, receipt: null, clientOpId: `exp-${suffix}` }),
        );
      if (eid) {
        await must("SO-02 owner: cold expense detail in the route scope (reload / notice link)", () => createApiSocial(a.client, userA).expenses.get(eid!, scope), (e) => `canApprove=${e.canApprove} status=${e.status}`);
        if (aid) await refused("SO-02 owner: the expense is not readable through another scope", () => createApiSocial(a.client, userA).expenses.get(eid!, { kind: "activity", id: aid }), ["not-found", "forbidden"]);
        await must("owner: expenses list", () => A.expenses.list(scope), size);
        await must("owner: expense detail after list", () => A.expenses.get(eid!), (e) => `canApprove=${e.canApprove} status=${e.status}`);
        await refused("member: approve own proposal", () => B.expenses.approve(eid!), ["forbidden", "not-found", "conflict"]);
        await must("owner: approve", () => A.expenses.approve(eid!));
        const mine = await must("SO-04 member: own balance only", () => B.balances.forScope(scope), (x) => `net=${x.mine.net} everyone=${x.everyone ? "yes" : "no"}`);
        if (mine) check("SO-04 member: no whole-scope figures", mine.everyone === null);
        const all = await must("owner: all balances", () => A.balances.forScope(scope), (x) => `net=${x.mine.net} everyone=${x.everyone?.length ?? "no"}`);
        check("balances: exact and opposite", !!mine && !!all && mine.mine.net === -all.mine.net && Math.abs(mine.mine.net) >= 500, `${mine?.mine.net}/${all?.mine.net}`);
        const transfer = all?.transfers[0];
        if (all && all.mine.net < 0 && transfer) {
          await must("owner: record settlement", () => A.settlements.record({ scope, fromId: transfer.fromId, toId: transfer.toId, amount: transfer.amount, note: "", clientOpId: `set-${suffix}` }));
          const row = (await B.settlements.list(scope)).find((s) => s.awaitingMe);
          if (row) await must("member: confirm settlement", () => B.settlements.confirm(row.id));
          else fail("member: settlement awaiting me", "missing");
          await must("member: balance after settlement", () => B.balances.forScope(scope), (x) => `net=${x.mine.net}`);
        } else skipped("settlement", `owner net ${all?.mine.net}, transfers ${all?.transfers.length ?? 0}`);
      } else skipped("expense approval, balances, settlement", "no proposal");

      // Lending: owner offers a group thing to B (connection id), B accepts, handover + receipt.
      const thing = await must("A: add group thing", () => A.lending.addThing({ name: `Live thing ${suffix}`, category: "other", condition: "", notes: "", groupId: gid! }));
      if (thing) {
        const loanId = await must("A: lend to B", () => A.lending.lendTo(thing, bPerson.id, "", ""));
        if (!loanId) skipped("loan steps", "no loan");
        else {
          await must("member: accept loan", () => B.lending.accept(loanId, true));
          await must("owner: handover", () => A.lending.loans(null).then(() => A.lending.step(loanId)));
          await must("member: receive", () => B.lending.loans(null).then(() => B.lending.step(loanId)));
          await must("member: return", () => B.lending.loans(null).then(() => B.lending.step(loanId)));
          await must("owner: confirm return", () => A.lending.loans(null).then(() => A.lending.step(loanId)));
        }
      }

      // Goals: owner creates a challenge, member joins and logs.
      const goal = await must("owner: create challenge", () => A.challenges.create(gid!, { title: `Live ch ${suffix}`, unit: "km", target: 10, endDay: today }));
      if (!goal) skipped("challenge participation", "no challenge");
      else {
        await must("member: join challenge", () => B.challenges.join(goal));
        await must("member: log 3", () => B.challenges.log(goal, 3, today));
        await must("owner: challenge total", () => A.challenges.list(gid!), (l) => `total=${l.find((c) => c.id === goal)?.total}`);
      }

      // Leave: access is revoked.
      const exit = await must("member: exit check", () => B.exit.check(gid!), (x) => `obligations=${x.obligations.length}`);
      if (exit && (await must("member: leave", () => B.exit.leave(gid!, exit.departureConfirmation).then(() => true)))) {
        const fresh = createApiSocial(b.client, await userOf(b.client));
        await must("left: access", () => fresh.groups.access(gid!), (x) => x.kind);
        await must("left: directory omits group", async () => {
          if ((await fresh.groups.directory()).groups.some((g) => g.id === gid)) throw new Error("still listed");
        });
        await refused("left: events", () => fresh.groups.events(gid!));
        if (aid) await refused("left: group activity", () => fresh.activities.get(aid));
      }
    } finally {
      if (gid) {
        const check = await A.exit.check(gid).catch(() => null);
        await must("owner: delete throw-away group", () => A.exit.deleteGroup(gid!, process.env.API_LIVE_PASSWORD!, check?.deletion?.confirmation ?? null));
      }
      if (!before.discoverable || !before.allowFriendRequests) await must("teardown: restore B privacy", () => setPrivacy({ discoverable: before.discoverable, allowFriendRequests: before.allowFriendRequests }));
      a.end();
      b.end();
      const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
      console.log(report);
    }
    expect(failures).toEqual([]);
  });

  // Targeted: leave revokes access (isolated rerun of the steps a void return skipped in the full run).
  it("leave revokes group and ledger access", { timeout: 300_000 }, async () => {
    log.length = 0;
    failures.length = 0;
    const a = await liveSession();
    const b = await liveSession(second!);
    const userA = await userOf(a.client);
    const userB = await userOf(b.client);
    const A = createApiSocial(a.client, userA);
    const B = createApiSocial(b.client, userB);
    const suffix = Date.now().toString(36);
    let gid: string | undefined;
    try {
      const bPerson = (await A.connections.list()).find((c) => c.person.name === userB.name)?.person;
      if (!bPerson) throw new Error("A and B are not connected (run the full check first)");
      gid = await must("A: create group", () => A.groups.create({ name: `Live SO leave ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", visibility: "private", inviteIds: [], clientOpId: `sol-${suffix}` }));
      if (!gid) throw new Error("no group");
      await must("A: invite B", () => A.invitations.send(gid!, [bPerson.id]), size);
      const pending = (await B.invitations.pending()).items.find((i) => i.groupId === gid);
      if (!pending) throw new Error("invitation not listed");
      await must("B: accept", () => B.invitations.answerPending(pending, true));
      await must("member: group readable", () => B.groups.events(gid!), size);
      const exit = await must("member: exit check", () => B.exit.check(gid!), (x) => `obligations=${x.obligations.length}`);
      if (!exit) throw new Error("no exit check");
      const left = await must("member: leave", () => B.exit.leave(gid!, exit.departureConfirmation).then(() => true));
      if (!left) throw new Error("leave failed");
      const fresh = createApiSocial(b.client, userB);
      await must("left: access is not member", async () => {
        const x = await fresh.groups.access(gid!);
        if (x.kind === "member") throw new Error("still a member");
        return x.kind;
      }, (k) => k);
      await must("left: directory omits group", async () => {
        if ((await fresh.groups.directory()).groups.some((g) => g.id === gid)) throw new Error("still listed");
      });
      await refused("left: group history", () => fresh.groups.events(gid!));
      await refused("left: group expenses", () => fresh.expenses.list({ kind: "group", id: gid! }));
      await refused("left: group activities", () => fresh.activities.mine("all", gid!));
    } finally {
      if (gid) {
        const c = await A.exit.check(gid).catch(() => null);
        await must("owner: delete throw-away group", () => A.exit.deleteGroup(gid!, process.env.API_LIVE_PASSWORD!, c?.deletion?.confirmation ?? null));
      }
      a.end();
      b.end();
      const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `--- targeted leave run ---\n${new Date().toISOString()}\n${report}\n`, { flag: "a" });
      console.log(report);
    }
    expect(failures).toEqual([]);
  });

  // Targeted SO-05: B's discovery opt-in through the Client seam decides whether A's exact-email lookup finds B.
  it("SO-05 discovery opt-in, persistence, opt-out and blocking", { timeout: 300_000 }, async () => {
    log.length = 0;
    failures.length = 0;
    type Privacy = { discoverable: boolean; allowFriendRequests: boolean; revision: number };
    type Raw = { request: (m: "get" | "patch" | "post", p: string, init?: object) => Promise<{ data: unknown }> };
    const a = await liveSession();
    const b = await liveSession(second!);
    const rawA = a.client as unknown as Raw;
    const rawB = b.client as unknown as Raw;
    const userA = await userOf(a.client);
    const userB = await userOf(b.client);
    const B = createApiSocial(b.client, userB);
    const read = async (raw: Raw) => (await raw.request("get", "/api/v1/social/privacy")).data as Privacy;
    const restore = async (raw: Raw, to: Privacy) => {
      const now = await read(raw);
      if (now.discoverable === to.discoverable && now.allowFriendRequests === to.allowFriendRequests) return "unchanged";
      await raw.request("patch", "/api/v1/social/privacy", { header: { "If-Match": `"${now.revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: { discoverable: to.discoverable, allowFriendRequests: to.allowFriendRequests } });
      return "restored";
    };
    const findsB = async () => ((await rawA.request("post", "/api/v1/social/discovery", { body: { email: second!.email } })).data as { items: { id: string }[] }).items.some((p) => p.id === userB.id);
    const originalA = await read(rawA);
    const originalB = await read(rawB);
    log.push({ step: "original privacy recorded (A, B)", result: `PASS A.discoverable=${originalA.discoverable} B.discoverable=${originalB.discoverable}` });
    try {
      // Requests must be allowed for discovery to be the only variable.
      if (!originalB.allowFriendRequests) await must("setup: B allows requests (existing radio)", () => B.connections.setPrivacy("everyone"));
      await must("B: discovery off (Client seam)", () => B.connections.setDiscoverable(false));
      await must("off: A's exact-email lookup does not find B", async () => {
        if (await findsB()) throw new Error("found");
      });
      await must("B: explicit opt-in (Client seam)", () => B.connections.setDiscoverable(true));
      await must("persisted after reload (fresh adapter)", async () => {
        if (!(await createApiSocial(b.client, userB).connections.discoverable())) throw new Error("not persisted");
      });
      await must("on: A's exact-email lookup finds B", async () => {
        if (!(await findsB())) throw new Error("not found");
      });
      await must("on: a different, inexact email finds nobody", async () => {
        const data = (await rawA.request("post", "/api/v1/social/discovery", { body: { email: `x${second!.email}` } })).data as { items: unknown[] };
        if (data.items.length) throw new Error("found");
      });
      const aPerson = (await B.connections.list()).find((c) => c.person.name === userA.name)?.person;
      if (!aPerson) fail("block: A in B's connections", "missing (the block check needs it)");
      else {
        const blocksBefore = new Set((await B.blocks.list()).map((x) => x.id));
        await must("B blocks A", () => B.connections.block(aPerson.id));
        await must("blocked: A's lookup does not find B even though B is discoverable", async () => {
          if (await findsB()) throw new Error("found");
        });
        const entry = (await B.blocks.list()).find((x) => x.active && !blocksBefore.has(x.id));
        if (entry) await must("B unblocks A (recoverable)", () => B.blocks.unblock(entry.id));
        else fail("block listed", "missing");
        await must("unblocked: A's lookup finds B again", async () => {
          if (!(await findsB())) throw new Error("not found");
        });
      }
      await must("B: opt-out", () => B.connections.setDiscoverable(false));
      await must("off again: A's lookup does not find B", async () => {
        if (await findsB()) throw new Error("found");
      });
    } finally {
      await must("teardown: restore B privacy", () => restore(rawB, originalB), (x) => x);
      await must("teardown: restore A privacy", () => restore(rawA, originalA), (x) => x);
      a.end();
      b.end();
      const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `--- targeted SO-05 run ---\n${new Date().toISOString()}\n${report}\n`, { flag: "a" });
      console.log(report);
    }
    expect(failures).toEqual([]);
  });
});

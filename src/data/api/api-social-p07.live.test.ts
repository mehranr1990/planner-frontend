import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { SocialError, type SocialRepository } from "../social-repositories";
import { createApiSocial } from "./api-social-repository";
import { liveSession } from "./live-support";

/*
 * Env-gated P07 live journey (SEC-4, SOC-1, SOC-3, SOC-5, SEC-1/SOC-4) against the LOCAL isolated Backend with synthetic
 * accounts, driven through the real Client adapter createApiSocial. Raw HTTP (client.request) only reads an exact status.
 * API_LIVE_P07_ACCOUNTS = JSON { org, part, conn, blocked, outsider } of { email, password }.
 * LIVE_REPORT=<file> keeps the step log. Never run against production; never run automatically.
 * Results: PASS · FAIL · EXPECTED REFUSAL · INFO. Finance (SOC-2/SOC-6) is not covered here.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P07_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<"org" | "part" | "conn" | "blocked" | "outsider", Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);

const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const detail = (error: unknown) =>
  error instanceof SocialError ? `${error.code}${error.reason ? ` ${error.reason}` : ""}` : error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : String(error);
const fail = (step: string, why: string) => {
  log.push({ step, result: `FAIL ${why}` });
  failures.push(`${step}: ${why}`);
};
const info = (step: string, text: string) => log.push({ step, result: `INFO ${text}` });
const check = (step: string, ok: boolean, text = "") => (ok ? log.push({ step, result: `PASS${text ? ` ${text}` : ""}` }) : fail(step, text || "check failed"));
async function must<T>(step: string, run: () => Promise<T>, show?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    log.push({ step, result: `PASS${show ? ` ${show(value)}` : ""}` });
    return value;
  } catch (error) {
    fail(step, detail(error));
    return undefined;
  }
}
async function refused(step: string, run: () => Promise<unknown>, codes: string[] = ["forbidden", "not-found"], reason?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const code = error instanceof SocialError ? error.code : "?";
    if (codes.includes(code) && (!reason || (error as SocialError).reason === reason)) log.push({ step, result: `EXPECTED REFUSAL ${detail(error)}` });
    else fail(step, `unexpected ${detail(error)}`);
  }
}

// 429-safe client: a throttled request is not processed, so retrying it is exact.
const throttled = (client: ApiClient): ApiClient =>
  new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await (target.request as (...a: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
            if (error instanceof ApiHttpError && error.status >= 500) info("HTTP 5xx from Backend", `${String(args[0]).toUpperCase()} ${String(args[1])} -> ${error.status} ${error.code ?? ""}`);
            if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 6) throw error;
            await sleep(Math.min(30_000, Math.max(3_000, (error.retryAfter ?? 5) * 1000)));
          }
        }
      };
    },
  });
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 6) throw error;
      await sleep(11_000);
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = { request: (m: string, p: string, init?: object) => Promise<{ data: Record<string, any> }> };
const raw = (client: ApiClient) => client as unknown as Raw;
const key = () => crypto.randomUUID();
/** Exact HTTP status of a raw request (200 = success). */
async function status(client: ApiClient, method: string, path: string, init?: object): Promise<number> {
  try {
    await raw(client).request(method, path, init);
    return 200;
  } catch (error) {
    return error instanceof ApiHttpError ? error.status : -1;
  }
}
async function get(client: ApiClient, path: string, init?: object) {
  return (await raw(client).request("get", path, init)).data;
}
const userOf = async (client: ApiClient) => {
  const data = await get(client, "/api/v1/auth/get-session");
  return { id: data.user.id as string, name: data.user.name as string };
};
const asSet = (rows: { id: string }[]) => new Set(rows.map((r) => r.id));
const hdr = (extra: Record<string, string> = {}) => ({ "Idempotency-Key": key(), ...extra });

type Who = "org" | "part" | "conn" | "blocked" | "outsider";

describe.skipIf(!live)("P07 Social live journey (real adapters, scratch Backend)", () => {
  it("SEC-4, SOC-1, SOC-3, SOC-5, SEC-1/SOC-4", { timeout: 1_800_000 }, async () => {
    const sessions = {} as Record<Who, Awaited<ReturnType<typeof liveSession>>>;
    const cl = {} as Record<Who, ApiClient>;
    const U = {} as Record<Who, { id: string; name: string }>;
    const R = {} as Record<Who, SocialRepository>;
    for (const who of ["org", "part", "conn", "blocked", "outsider"] as Who[]) {
      sessions[who] = await patiently(() => liveSession(accounts![who]));
      cl[who] = throttled(sessions[who].client);
      U[who] = await userOf(cl[who]);
      R[who] = createApiSocial(cl[who], U[who]);
    }
    // Exact-email discovery needs the target's opt-in (server default off); done through the adapter, as the Settings screen does.
    for (const who of ["org", "part", "conn", "blocked"] as Who[])
      await must(`setup: ${who} opts in to discovery (connections.setDiscoverable)`, async () => {
        if (!(await R[who].connections.discoverable())) await R[who].connections.setDiscoverable(true);
        if ((await R[who].connections.privacy()) !== "everyone") await R[who].connections.setPrivacy("everyone");
        return `${await R[who].connections.discoverable()}`;
      }, (v) => `discoverable=${v}`);
    info("setup: outsider", "left at server defaults (never connected, not discoverable)");
    log.push({ step: "setup: five sessions", result: `PASS ${Object.values(U).map((u) => u.name).join(", ")}` });
    const today = sessions.org.today;
    const suffix = Date.now().toString(36).slice(-6);
    const O = R.org;
    const stage = async (name: string, run: () => Promise<void>) => {
      log.push({ step: `==== ${name}`, result: "START" });
      try {
        await run();
      } catch (error) {
        fail(`${name}: aborted`, detail(error));
      }
    };
    const connect = async (a: Who, b: Who) => {
      if ((await R[a].connections.list()).some((c) => c.person.id === U[b].id)) return info(`connect ${a}–${b}`, "already connected");
      await must(`${a}: connection request to ${b}`, () => R[a].connections.request(accounts![b].email, ""));
      const incoming = (await R[b].connections.requests()).find((r) => r.direction === "incoming" && r.person.id === U[a].id);
      if (!incoming) return fail(`${b}: incoming request from ${a} listed`, "missing");
      await must(`${b}: accept ${a}`, () => R[b].connections.accept(incoming.id));
      check(`${a}–${b}: connected`, (await R[a].connections.list()).some((c) => c.person.id === U[b].id));
    };

    // ───────────────────────── SEC-4 ─────────────────────────
    await stage("SEC-4 block / unblock / block again", async () => {
      await connect("blocked", "org");
      const activeBlocks = async (repo: SocialRepository) => asSet(await repo.blocks.list());
      const before = await activeBlocks(O);
      await must("org: block `blocked` (connections.block)", () => O.connections.block(U.blocked.id));
      const afterFirst = await O.blocks.list();
      const first = afterFirst.find((b) => !before.has(b.id));
      check("org: blocks.list shows the new active block", !!first, `entries=${afterFirst.length}`);
      check("org: blocked is no longer a connection", !(await O.connections.list()).some((c) => c.person.id === U.blocked.id));
      await must("blocked (while blocked): new connection request (privacy-preserving)", () => R.blocked.connections.request(accounts!.org.email, ""), (x) => JSON.stringify(x));
      check("blocked: no incoming request reaches org while blocked", !(await O.connections.requests()).some((r) => r.person.id === U.blocked.id));
      check("blocked: org is not in blocked's connections", !(await R.blocked.connections.list()).some((c) => c.person.id === U.org.id));
      if (first) {
        await must("org: unblock (blocks.unblock)", () => O.blocks.unblock(first.id));
        check("org: block no longer active after unblock", !(await activeBlocks(O)).has(first.id));
      }
      await must("blocked (after unblock): sends a new request again", () => R.blocked.connections.request(accounts!.org.email, ""), (x) => JSON.stringify(x));
      const again = (await O.connections.requests()).find((r) => r.direction === "incoming" && r.person.id === U.blocked.id);
      info("blocked: request after unblock", again ? "server accepted, incoming request visible to org" : "no incoming request visible to org (server did not create one)");
      const beforeSecond = await activeBlocks(O);
      await must("org BLOCKS AGAIN (same adapter; was hard-coded If-Match 1)", () => O.connections.block(U.blocked.id));
      const second = (await O.blocks.list()).filter((b) => !beforeSecond.has(b.id));
      info("org: second block record", second.length ? `new record id (${second.length})` : "same record reactivated (revision advanced)");
      check("org: block is active again", (await O.blocks.list()).length > beforeSecond.size || (await activeBlocks(O)).size >= 1);

      // Simulated reload: fresh adapter instances have no remembered revision (the adapter probes it).
      for (const round of [1, 2]) {
        const fresh = createApiSocial(cl.org, U.org);
        const active = await fresh.blocks.list();
        check(`reload ${round}: fresh adapter lists the active block`, active.length >= 1, `entries=${active.length}`);
        const entry = active.find((b) => b.active);
        if (entry) await must(`reload ${round}: fresh adapter unblocks`, () => fresh.blocks.unblock(entry.id));
        const again2 = createApiSocial(cl.org, U.org);
        await must(`reload ${round}: another fresh adapter blocks again (revision probe)`, () => again2.connections.block(U.blocked.id));
        check(`reload ${round}: block active after re-block`, (await again2.blocks.list()).length >= 1);
      }
      await must("blocked (blocked again): new request is accepted silently but creates nothing", () => R.blocked.connections.request(accounts!.org.email, ""));
      check("blocked (blocked again): org sees no request or connection", !(await O.connections.requests()).some((r) => r.person.id === U.blocked.id) && !(await O.connections.list()).some((c) => c.person.id === U.blocked.id));
      // Errors surface unchanged.
      await refused("org: block a user id that does not exist", () => O.connections.block(crypto.randomUUID()), ["not-found", "invalid", "forbidden"]);
      await refused("org: unblock an unknown block id (adapter: not-found)", () => O.blocks.unblock(crypto.randomUUID()), ["not-found"]);
      const ids = await O.blocks.list();
      if (ids[0]) {
        const s = await status(cl.outsider, "post", "/api/v1/social/blocks/{id}/unblock", { path: { id: ids[0].id }, header: hdr({ "If-Match": '"1"' }), body: {} });
        check("outsider: raw unblock of org's block is refused", s === 403 || s === 404 || s === 412 || s === 409, `HTTP ${s}`);
        const s2 = await status(cl.outsider, "get", "/api/v1/social/blocks");
        info("outsider: own blocks list status", `HTTP ${s2}`);
      }
      const listed = await R.outsider.blocks.list();
      check("outsider: blocks.list shows none of org's blocks", !listed.some((b) => ids.some((i) => i.id === b.id)));
    });

    await stage("connect org–part and org–conn", async () => {
      await connect("org", "part");
      await connect("org", "conn");
    });
    const partP = U.part.id;
    const connP = U.conn.id;

    // ───────────────────────── SOC-1 ─────────────────────────
    let aid: string | undefined;
    await stage("SOC-1 independent activity", async () => {
      const day = addDaysToDay(today, 3);
      aid = await must("org: create independent activity (ledgerCurrency EUR)", () =>
        O.activities.create({ title: `P07 act ${suffix}`, template: "gathering", groupId: null, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", ledgerCurrency: "EUR", guestIds: [], withPoll: false, clientOpId: `p07-a-${suffix}` }),
      );
      if (!aid) return;
      const a = aid;
      const rawAct = await get(cl.org, "/api/v1/social-activities/{id}", { path: { id: a } });
      check("activities.create persisted ledgerCurrency/ledgerLocked", rawAct.ledgerCurrency === "EUR" && rawAct.ledgerLocked === false, `ledgerCurrency=${rawAct.ledgerCurrency} ledgerLocked=${rawAct.ledgerLocked}`);
      await must("org: invite part", () => O.activityAdmin.invite(a, partP));
      await must("org: invite conn", () => O.activityAdmin.invite(a, connP));
      await must("part: sees the invitation (activities.mine)", async () => {
        if (!(await R.part.activities.mine("all")).some((x) => x.id === a)) throw new Error("not listed");
      });
      await must("part: joins (rsvp going)", () => R.part.activities.rsvp(a, "going"));
      await must("conn: joins (rsvp going)", () => R.conn.activities.rsvp(a, "going"));
      const d = await must("org: detail shows three attendees", () => O.activities.get(a), (x) => `attendees=${x.attendees.length}`);
      check("org: attendees are org, part, conn", !!d && d.attendees.length === 3);

      await must("org: edit activity (activityAdmin.edit)", () => O.activityAdmin.edit(a, { title: `P07 act ${suffix} edited`, place: "Park", description: "desc" }));
      const edited = await O.activities.get(a);
      check("edit persisted", edited.title.endsWith("edited") && edited.place === "Park" && edited.description === "desc", `${edited.title} / ${edited.place}`);
      await must("org: add itinerary item", () => O.activities.addItineraryItem(a, addDaysToDay(today, 3), { time: "11:00", title: "Secret itinerary title", place: "", note: "" }));
      await must("org: add checklist item", () => O.checklist.add(a, "Bring water"));
      const detail1 = await O.activities.get(a);
      const itin = detail1.itinerary.flatMap((x) => x.items).find((i) => i.title === "Secret itinerary title");
      const todo = detail1.checklist.find((i) => i.title === "Bring water");
      check("itinerary and checklist items visible", !!itin && !!todo);
      if (itin) {
        await must("org: editItem (itinerary title)", () => O.activityAdmin.editItem!(a, itin.id, { title: "Secret itinerary title 2", place: "Gate" }));
        check("editItem persisted", (await O.activities.get(a)).itinerary.flatMap((x) => x.items).some((i) => i.id === itin.id && i.title.endsWith("2") && i.place === "Gate"));
        await must("org: deleteItem", () => O.activityAdmin.deleteItem(a, itin.id));
        check("deleted item is gone", !(await O.activities.get(a)).itinerary.flatMap((x) => x.items).some((i) => i.id === itin.id));
        await must("org: restoreItem (Undo)", () => O.activityAdmin.restoreItem!(a, itin.id));
        check("restored item is back", (await O.activities.get(a)).itinerary.flatMap((x) => x.items).some((i) => i.id === itin.id));
      }
      if (todo) {
        await must("part: toggle checklist item", () => R.part.checklist.toggle(a, todo.id));
        try {
          await O.activityAdmin.editItem!(a, todo.id, { title: "Bring more water" });
          info("org: editItem on an item another user just changed", "accepted (cache was fresh)");
        } catch (error) {
          info("org: editItem on an item another user just changed", `stale revision surfaced unchanged: ${detail(error)}`);
          await must("org: editItem retry after the adapter dropped its stale cache", () => O.activityAdmin.editItem!(a, todo.id, { title: "Bring more water" }));
        }
      }

      // Free/busy: consent only, busy/free only, never titles.
      await must("org: freeBusy.share true", () => O.freeBusy.share(a, true));
      await must("part: freeBusy.share true", () => R.part.freeBusy.share(a, true));
      const view = await must("org: freeBusy.range", () => O.freeBusy.range(a), (v) => v.rows.map((r) => `${r.person.name || r.person.id}:${r.consent}`).join(" "));
      if (view) {
        const consent = (id: string) => view.rows.find((r) => r.person.id === id || (id === U.org.id && r.person.id === "me"))?.consent;
        check("free/busy: org and part shared, conn (did not consent) not exposed", consent(U.org.id) === "shared" && consent(partP) === "shared" && consent(connP) === "none", `org=${consent(U.org.id)} part=${consent(partP)} conn=${consent(connP)}`);
        const cells = new Set(view.rows.flatMap((r) => r.days.flatMap((x) => x.slots)));
        check("free/busy cells are only free/busy/not-shared", [...cells].every((c) => ["free", "busy", "not-shared"].includes(c)), [...cells].join(","));
        const text = JSON.stringify(view);
        check("free/busy view never carries titles", !text.includes("Secret itinerary") && !text.includes(`P07 act ${suffix}`) && !text.includes("Bring"));
        const connRow = view.rows.find((r) => r.person.id === connP);
        check("free/busy: conn row is entirely not-shared", !!connRow && connRow.days.every((x) => x.slots.every((s) => s === "not-shared")));
      }
      const rawFb = await get(cl.org, "/api/v1/social-activities/{id}/free-busy", { path: { id: a } });
      const keys = new Set((rawFb.items as object[]).flatMap((i) => Object.keys(i)));
      check("raw free-busy response: only participant + capturedAt + busy intervals + display name, no titles", [...keys].every((k) => ["participantId", "intervals", "capturedAt", "displayName"].includes(k)), [...keys].join(","));
      const intervalKeys = new Set((rawFb.items as { intervals: object[] }[]).flatMap((i) => i.intervals.flatMap((x) => Object.keys(x))));
      check("raw free-busy intervals carry only start/end", [...intervalKeys].every((k) => ["start", "end"].includes(k)), [...intervalKeys].join(",") || "(no intervals)");
      check("raw free-busy: non-consenting conn has no row", (rawFb.items as { participantId: string }[]).length === 2, `rows=${rawFb.items.length}`);
      const sSeen = await status(cl.conn, "get", "/api/v1/social-activities/{id}/free-busy", { path: { id: a } });
      info("conn: raw GET free-busy (own consent not given)", `HTTP ${sSeen}`);
      await must("part: freeBusy.share false (DELETE)", () => R.part.freeBusy.share(a, false));
      check("after unshare part is not-shared again", (await O.freeBusy.range(a)).rows.find((r) => r.person.id === partP)?.consent === "none");
      await refused("conn: freeBusy.request (unsupported by contract)", () => R.conn.freeBusy.request(a, partP), ["unsupported"]);

      // Roles.
      await refused("part (participant): edit activity", () => R.part.activityAdmin.edit(a, { title: "hijack" }), ["forbidden"]);
      await refused("part (participant): remove participant conn", () => R.part.activityAdmin.removeParticipant(a, connP), ["forbidden"]);
      await refused("part (participant): setOrganiser self", () => R.part.activityAdmin.setOrganiser(a, partP, true), ["forbidden"]);
      await refused("part (participant): cancel activity", () => R.part.activities.cancel(a, ""), ["forbidden"]);
      await refused("part (participant): add itinerary", () => R.part.activities.addItineraryItem(a, today, { time: "09:00", title: "x", place: "", note: "" }), ["forbidden"]);

      await must("org: setOrganiser part true", () => O.activityAdmin.setOrganiser(a, partP, true));
      check("part is organiser", (await O.activities.get(a)).attendees.find((x) => x.person.id === partP)?.organiser === true);
      try {
        await R.part.activityAdmin.edit(a, { place: "By part" });
        log.push({ step: "part (co-organizer): edit activity", result: "PASS" });
      } catch (error) {
        info("part (co-organizer): edit with a stale cached revision", `surfaced unchanged: ${detail(error)}`);
        await must("part (co-organizer): edit activity (retry after the adapter dropped its stale cache)", () => R.part.activityAdmin.edit(a, { place: "By part" }));
      }
      await must("org: setOrganiser part false", () => O.activityAdmin.setOrganiser(a, partP, false));
      check("part is no longer organiser", (await O.activities.get(a)).attendees.find((x) => x.person.id === partP)?.organiser === false);
      await refused("part (demoted): edit activity", () => R.part.activityAdmin.edit(a, { place: "again" }), ["forbidden"]);

      // Outsider: never connected, never invited.
      await refused("outsider: activities.get", () => R.outsider.activities.get(a));
      await refused("outsider: edit", () => R.outsider.activityAdmin.edit(a, { title: "x" }));
      await refused("outsider: freeBusy.range", () => R.outsider.freeBusy.range(a));
      await refused("outsider: freeBusy.share", () => R.outsider.freeBusy.share(a, true));
      await refused("outsider: checklist.add", () => R.outsider.checklist.add(a, "x"));
      await refused("outsider: invite someone", () => R.outsider.activityAdmin.invite(a, U.outsider.id));
      await refused("outsider: rsvp", () => R.outsider.activities.rsvp(a, "going"));
      await refused("outsider: join", () => R.outsider.activityAdmin.join(a), ["forbidden", "not-found", "conflict"]);
      await refused("outsider: removeParticipant", () => R.outsider.activityAdmin.removeParticipant(a, connP));
      await refused("outsider: cancel", () => R.outsider.activities.cancel(a, ""));
      check("outsider: activity not in mine()", !(await R.outsider.activities.mine("all")).some((x) => x.id === a));
      check("outsider: nothing in the calendar projection", !(await R.outsider.activities.projections(today, addDaysToDay(today, 10))).some((x) => x.activityId === a));

      // Remove conn; they lose access.
      await must("org: removeParticipant conn", () => O.activityAdmin.removeParticipant(a, connP));
      await refused("conn (removed): activities.get", () => R.conn.activities.get(a));
      await refused("conn (removed): freeBusy.range", () => R.conn.freeBusy.range(a));
      await refused("conn (removed): add checklist", () => R.conn.checklist.add(a, "x"));
      await refused("conn (removed): rsvp", () => R.conn.activities.rsvp(a, "going"), ["forbidden", "not-found", "conflict"]);
      const connList = (await R.conn.activities.mine("all")).find((x) => x.id === a);
      info("conn (removed): activities.mine", connList ? "still listed (row only)" : "no longer listed");

      // Leave rules.
      await must("org: setOrganiser part true (again)", () => O.activityAdmin.setOrganiser(a, partP, true));
      await must("part (co-organizer): leave", () => R.part.activityAdmin.leave(a));
      await refused("part (left): edit", () => R.part.activityAdmin.edit(a, { title: "x" }));
      try {
        await O.activityAdmin.leave(a);
        fail("org (last organizer): leave", "allowed (expected a refusal)");
      } catch (error) {
        const e = error instanceof SocialError ? error : null;
        check("org (last organizer): leave refused with a reason", !!e && e.code !== "unsupported", detail(error));
        info("org (last organizer): refusal reason", detail(error));
      }

      // Cancel and close.
      await must("org: cancel activity (empty body)", () => O.activities.cancel(a, ""));
      const cancelled = await O.activities.get(a);
      check("activity state is cancelled", cancelled.server?.state === "cancelled", cancelled.server?.state);
      const a2 = await must("org: create 2nd activity", () =>
        O.activities.create({ title: `P07 close ${suffix}`, template: "blank", groupId: null, startDay: addDaysToDay(today, 4), endDay: addDaysToDay(today, 4), startTime: "09:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", guestIds: [], withPoll: false, clientOpId: `p07-b-${suffix}` }),
      );
      if (a2) {
        const raw2 = await get(cl.org, "/api/v1/social-activities/{id}", { path: { id: a2 } });
        info("2nd activity without ledgerCurrency", `ledgerCurrency=${raw2.ledgerCurrency} ledgerLocked=${raw2.ledgerLocked}`);
        await must("org: lifecycle close", () => O.activityAdmin.close(a2));
        const closed = await O.activities.get(a2);
        check("activity state is closed", closed.server?.state === "closed", closed.server?.state);
      }
    });

    // ───────────────────────── SOC-3 ─────────────────────────
    await stage("SOC-3 circles", async () => {
      const circle = await must("org: circles.create", () => O.circles.create(`P07 circle ${suffix}`));
      if (!circle) return;
      check("circle listed", (await O.circles.list()).some((c) => c.id === circle.id));
      await must("org: add part to circle", () => O.circles.setMembership(circle.id, partP, true));
      check("part labelled in connections", (await O.connections.list()).find((c) => c.person.id === partP)?.circleIds.includes(circle.id) === true);
      await refused("outsider: circles.remove of org's circle", () => R.outsider.circles.remove(circle.id), ["not-found", "forbidden"]);
      const s = await status(cl.outsider, "delete", "/api/v1/social/circles/{id}", { path: { id: circle.id }, header: hdr({ "If-Match": '"1"' }) });
      check("outsider: raw DELETE of org's circle refused", s === 403 || s === 404, `HTTP ${s}`);
      check("circle survived the cross-user attempts", (await O.circles.list()).some((c) => c.id === circle.id));
      await must("org: circles.remove", () => O.circles.remove(circle.id));
      check("circle is gone", !(await O.circles.list()).some((c) => c.id === circle.id));
    });

    await stage("SOC-3 lending (things, audience, loans)", async () => {
      const L = O.lendingServer;
      const thing = await must("org: createThing audience PRIVATE", () => L.createThing({ name: `P07 thing ${suffix}`, description: "d", audience: "private", groupId: null }));
      if (!thing) return;
      const sees = async (who: Who) => (await R[who].lendingServer.connectionThings()).some((t) => t.id === thing);
      check("PRIVATE: conn does not see it", !(await sees("conn")));
      check("PRIVATE: outsider does not see it", !(await sees("outsider")));
      check("PRIVATE: org sees it in mine()", (await O.lending.mine()).some((t) => t.id === thing && t.audience === "private"));
      await refused("PRIVATE: conn raw GET asset", async () => {
        const s = await status(cl.conn, "get", "/api/v1/social-assets/{id}", { path: { id: thing } });
        if (s === 200) return;
        throw new SocialError(s === 404 ? "not-found" : "forbidden", `HTTP ${s}`);
      });
      await must("org: editThing", () => L.editThing(thing, { name: `P07 thing ${suffix} v2`, description: "d2" }));
      await must("org: setThingAudience CONNECTIONS", () => L.setThingAudience(thing, "connections", null));
      check("CONNECTIONS: conn sees it", await sees("conn"));
      check("CONNECTIONS: part sees it", await sees("part"));
      check("CONNECTIONS: outsider does not see it", !(await sees("outsider")));
      check("CONNECTIONS: blocked does not see it", !(await sees("blocked")));
      check("CONNECTIONS: conn's view shows the edit", (await R.conn.lendingServer.connectionThings()).find((t) => t.id === thing)?.name.endsWith("v2") === true);
      const sOut = await status(cl.outsider, "get", "/api/v1/social-assets/{id}", { path: { id: thing } });
      check("CONNECTIONS: outsider raw GET refused", sOut === 403 || sOut === 404, `HTTP ${sOut}`);
      const sBlk = await status(cl.blocked, "get", "/api/v1/social-assets/{id}", { path: { id: thing } });
      check("CONNECTIONS: blocked raw GET refused", sBlk === 403 || sBlk === 404, `HTTP ${sBlk}`);
      await refused("conn: editThing of org's thing", () => R.conn.lendingServer.editThing(thing, { name: "hijack", description: "" }), ["forbidden", "not-found"]);
      await refused("conn: setThingAudience of org's thing", () => R.conn.lendingServer.setThingAudience(thing, "private", null), ["forbidden", "not-found"]);
      await refused("conn: archiveThing of org's thing", () => R.conn.lendingServer.archiveThing(thing), ["forbidden", "not-found"]);

      // Loan flow on this thing.
      let loanId = await must("conn: lending.request (REQUEST loan)", () => R.conn.lending.request(thing, "", "", "front desk"));
      if (!loanId) {
        loanId = await must("fallback: org lendTo conn (OFFER loan)", () => O.lending.lendTo(thing, connP, "", "front desk"));
      }
      if (loanId) {
        const lid = loanId;
        const loansOf = async (who: Who) => (await R[who].lending.loans(null)).find((l) => l.id === lid);
        const first = await loansOf("org");
        check("org: loan listed", !!first, `status=${first?.status} allowed=${first?.allowedActions?.join("|")}`);
        const ownerAccept = first?.allowedActions?.includes("accept");
        const borrowerAccept = (await loansOf("conn"))?.allowedActions?.includes("accept");
        if (ownerAccept) await must("org: accept loan", () => O.lending.accept(lid, true));
        else if (borrowerAccept) await must("conn: accept loan", () => R.conn.lending.accept(lid, true));
        else info("loan accept", `no accept action offered (org=${first?.allowedActions?.join("|")})`);
        const STEPS = ["handover", "receive", "return", "confirm-return"];
        for (let i = 1; i <= 4; i++) {
          const lo = (await loansOf("org"))?.allowedActions ?? [];
          const lc = (await loansOf("conn"))?.allowedActions ?? [];
          const mover: Who | null = lo.some((x) => STEPS.includes(x)) ? "org" : lc.some((x) => STEPS.includes(x)) ? "conn" : null;
          if (!mover) {
            info(`loan step ${i}`, `no step open (org=${lo.join("|")} conn=${lc.join("|")})`);
            break;
          }
          await must(`loan step ${i}: ${mover} lending.step (${(mover === "org" ? lo : lc).filter((x) => STEPS.includes(x)).join("|")})`, () => R[mover].lending.step(lid));
        }
        const finalLoan = await loansOf("org");
        info("loan final state", `${finalLoan?.serverState} status=${finalLoan?.status}`);
        const hist = await must("org: loanHistory", () => O.lendingServer.loanHistory(lid), (h) => `${h.length} rows [${h.map((x) => x.action).join(",")}]`);
        check("loanHistory has entries", !!hist && hist.length > 0);
        await must("conn (borrower): loanHistory", () => R.conn.lendingServer.loanHistory(lid), (h) => `${h.length} rows`);
        await refused("outsider: loanHistory", () => R.outsider.lendingServer.loanHistory(lid), ["forbidden", "not-found"]);
        await refused("outsider: loanEvidence", () => R.outsider.lendingServer.loanEvidence(lid), ["forbidden", "not-found"]);
        check("outsider: loan not in loans()", !(await R.outsider.lending.loans(null)).some((l) => l.id === lid));
        check("part (not a party): loan not in loans()", !(await R.part.lending.loans(null)).some((l) => l.id === lid));
      }
      try {
        await L.archiveThing(thing);
        info("org: archiveThing after the loan flow", `allowed (loan state ${(await O.lending.loans(null)).find((l) => l.id === loanId)?.serverState})`);
      } catch (error) {
        info("org: archiveThing after the loan flow", `refused: ${detail(error)} (loan state ${(await O.lending.loans(null)).find((l) => l.id === loanId)?.serverState})`);
      }
      const spare = await must("org: createThing (no loan) with audience CONNECTIONS", () => L.createThing({ name: `P07 spare ${suffix}`, description: "", audience: "connections", groupId: null }));
      if (spare) {
        check("spare thing visible to conn before archiving", (await R.conn.lendingServer.connectionThings()).some((t) => t.id === spare));
        await must("org: archiveThing (no loan)", () => L.archiveThing(spare));
        check("archived thing leaves org's list", !(await O.lending.mine()).some((t) => t.id === spare));
        check("archived thing leaves conn's view", !(await R.conn.lendingServer.connectionThings()).some((t) => t.id === spare));
      }
    });

    await stage("SOC-3 lost & found (connections)", async () => {
      const L = O.lendingServer;
      const title = `P07 lost keys ${suffix}`;
      await must("org: postConnections (missing)", () => L.postConnections("missing", title, "blue keyring"));
      const post = (await O.lostFound.list(null)).find((p) => p.title === title);
      check("org: own post listed (mine)", !!post?.mine);
      if (!post) return;
      check("conn: sees the connections post", (await R.conn.lostFound.list(null)).some((p) => p.id === post.id));
      check("outsider: does not see it", !(await R.outsider.lostFound.list(null)).some((p) => p.id === post.id));
      check("blocked: does not see it", !(await R.blocked.lostFound.list(null)).some((p) => p.id === post.id));
      await must("conn: postConnections (found, same title)", () => R.conn.lendingServer.postConnections("found", title, "found blue keyring"));
      const matches = await must("org (reporter): matches", () => L.matches(post.id), (m) => `${m.length} match(es)`);
      info("matches content", matches ? matches.map((m) => `${m.kind}:${m.title}`).join(" | ") || "none" : "n/a");
      await refused("conn (not reporter): matches", () => R.conn.lendingServer.matches(post.id), ["forbidden", "not-found"]);
      await refused("part (not reporter): matches", () => R.part.lendingServer.matches(post.id), ["forbidden", "not-found"]);
      await refused("outsider: matches", () => R.outsider.lendingServer.matches(post.id), ["forbidden", "not-found"]);
      await refused("outsider: postEvidence", () => R.outsider.lendingServer.postEvidence(post.id), ["forbidden", "not-found"]);
      await refused("conn: postEvidence (private to reporter)", () => R.conn.lendingServer.postEvidence(post.id), ["forbidden", "not-found"]);
      await refused("outsider: claim", () => R.outsider.lostFound.claim(post.id, "mine"), ["forbidden", "not-found"]);
      await refused("conn: hide a connections post (no moderator)", () => R.conn.lendingServer.postAct(post.id, "hide"), ["forbidden", "not-found"]);
    });

    let gid: string | undefined;
    await stage("SOC-3 group lost & found moderation", async () => {
      gid = await must("org: create group (private)", () => O.groups.create({ name: `P07 grp ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", visibility: "private", inviteIds: [], clientOpId: `p07-g-${suffix}` }));
      if (!gid) return;
      const g = gid;
      await must("org: invite part and conn", () => O.invitations.send(g, [partP, connP]), (x) => `${x.length}`);
      for (const who of ["part", "conn"] as Who[]) {
        const pending = (await R[who].invitations.pending()).items.find((i) => i.groupId === g);
        if (pending) await must(`${who}: accept invitation`, () => R[who].invitations.answerPending(pending, true));
        else fail(`${who}: invitation listed`, "missing");
      }
      const t = `P07 group post ${suffix}`;
      await must("part (member): lostFound.post in group", () => R.part.lostFound.post(g, "missing", t, "umbrella"));
      const post = (await R.part.lostFound.list(g)).find((p) => p.title === t);
      check("part: own post listed", !!post);
      if (!post) return;
      check("conn (member): sees it", (await R.conn.lostFound.list(g)).some((p) => p.id === post.id));
      check("org (moderator): sees it", (await O.lostFound.list(g)).some((p) => p.id === post.id));
      await refused("conn (member, not moderator): hide", () => R.conn.lendingServer.postAct(post.id, "hide"), ["forbidden", "not-found"]);
      await refused("part (reporter, not moderator): hide", () => R.part.lendingServer.postAct(post.id, "hide"), ["forbidden", "not-found"]);
      await must("org (moderator): hide", () => O.lendingServer.postAct(post.id, "hide"));
      check("hidden: conn (non-moderator) no longer sees it", !(await R.conn.lostFound.list(g)).some((p) => p.id === post.id));
      const orgView = (await O.lostFound.list(g)).find((p) => p.id === post.id);
      info("hidden: moderator list", orgView ? `still visible, state=${orgView.serverState}` : "not listed");
      const partView = (await R.part.lostFound.list(g)).find((p) => p.id === post.id);
      info("hidden: reporter list", partView ? `still visible, state=${partView.serverState}` : "not listed");
      const sConn = await status(cl.conn, "get", "/api/v1/social-lost-found/{id}", { path: { id: post.id } });
      check("hidden: conn raw GET refused", sConn === 403 || sConn === 404, `HTTP ${sConn}`);
      await refused("outsider: group lostFound.list", () => R.outsider.lostFound.list(g), ["forbidden", "not-found"]);
      await must("org (moderator): unhide", () => O.lendingServer.postAct(post.id, "unhide"));
      check("unhidden: conn sees it again", (await R.conn.lostFound.list(g)).some((p) => p.id === post.id));
      await refused("outsider: lostFound.post into the group", () => R.outsider.lostFound.post(g, "found", "x", ""), ["forbidden", "not-found"]);
      await refused("outsider: group things", () => R.outsider.lending.groupThings(g), ["forbidden", "not-found"]);
    });

    // ───────────────────────── SOC-5 ─────────────────────────
    await stage("SOC-5 ownership handover regression", async () => {
      const h = await must("org: create handover group", () => O.groups.create({ name: `P07 handover ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", visibility: "private", inviteIds: [], clientOpId: `p07-h-${suffix}` }));
      if (!h) return;
      await must("org: invite part", () => O.invitations.send(h, [partP]));
      const pending = (await R.part.invitations.pending()).items.find((i) => i.groupId === h);
      if (pending) await must("part: accept invitation", () => R.part.invitations.answerPending(pending, true));
      else return fail("part: invitation listed", "missing");
      const members = await O.groups.access(h);
      const successor = members.kind === "member" ? members.group.members.find((m) => !m.isSelf)?.person.id : undefined;
      if (!successor) return fail("handover: successor seat found", "missing");
      // 1. decline
      const h1 = await must("1. org: handovers.start (to be declined)", () => O.handovers.start(h, successor));
      if (h1) {
        const info1 = await must("1. part: handovers.get", () => R.part.handovers.get(h, h1.handoverId), (x) => `state=${x.state} toMe=${x.toMe}`);
        check("1. part is the proposed successor", info1?.toMe === true);
        await must("1. part: decline", () => R.part.handovers.respond(h, h1.handoverId, "decline"));
        check("1. state after decline", (await O.handovers.get(h, h1.handoverId)).state !== "pending", (await O.handovers.get(h, h1.handoverId)).state);
        const acc = await O.groups.access(h);
        check("1. org is still owner after decline", acc.kind === "member" && acc.group.myRole === "owner");
      }
      // 2. revoke
      const h2 = await must("2. org: handovers.start (to be revoked)", () => O.handovers.start(h, successor));
      if (h2) {
        check("2. org (starter) sees fromMe", (await O.handovers.get(h, h2.handoverId)).fromMe === true);
        await refused("2. part (successor): revoke (not the starter)", () => R.part.handovers.respond(h, h2.handoverId, "revoke"), ["forbidden", "not-found", "conflict"]);
        await must("2. org: revoke", () => O.handovers.respond(h, h2.handoverId, "revoke"));
        check("2. state after revoke", (await O.handovers.get(h, h2.handoverId)).state !== "pending", (await O.handovers.get(h, h2.handoverId)).state);
        await refused("2. part: accept a revoked handover", () => R.part.handovers.respond(h, h2.handoverId, "accept", accounts!.part.password), ["conflict", "forbidden", "not-found", "invalid"]);
      }
      // 3. accept
      const h3 = await must("3. org: handovers.start (to be accepted)", () => O.handovers.start(h, successor));
      if (h3) {
        await refused("3. part: accept without a password (adapter)", () => R.part.handovers.respond(h, h3.handoverId, "accept"), ["invalid"], "PASSWORD_REQUIRED");
        await refused("3. outsider: handovers.get", () => R.outsider.handovers.get(h, h3.handoverId), ["forbidden", "not-found"]);
        await refused("3. outsider: decline", () => R.outsider.handovers.respond(h, h3.handoverId, "decline"), ["forbidden", "not-found"]);
        await refused("3. part: accept with a wrong password", () => R.part.handovers.respond(h, h3.handoverId, "accept", "Wrong-password-1!"), ["forbidden", "invalid", "conflict"]);
        await must("3. part: accept with the password", () => R.part.handovers.respond(h, h3.handoverId, "accept", accounts!.part.password));
        const partNow = await createApiSocial(cl.part, U.part).groups.access(h);
        check("3. part is now owner", partNow.kind === "member" && partNow.group.myRole === "owner", partNow.kind === "member" ? partNow.group.myRole ?? "" : partNow.kind);
        const orgNow = await createApiSocial(cl.org, U.org).groups.access(h);
        info("3. org after accept", orgNow.kind === "member" ? `role=${orgNow.group.myRole}` : orgNow.kind);
      }
    });

    // ───────────────────────── SEC-1 / SOC-4 ─────────────────────────
    await stage("SEC-1 / SOC-4 group create, discovery, currency", async () => {
      const privateText = `PRIVATE-DESCRIPTION-${suffix}`;
      const g1 = await must("org: create discoverable group, description but NO publicSummary", () =>
        O.groups.create({ name: `P07 disc ${suffix}`, description: privateText, publicSummary: "", topic: "other", currency: "irr", visibility: "discoverable", inviteIds: [], clientOpId: `p07-d1-${suffix}` }),
      );
      if (g1) {
        const rawG = await get(cl.org, "/api/v1/social-groups/{id}", { path: { id: g1 } });
        check("server: publicSummary is empty (not copied from description)", !rawG.publicSummary, `publicSummary=${JSON.stringify(rawG.publicSummary)}`);
        check("server: description stays private on the group", rawG.description === privateText && rawG.discoverable === true);
        const disc = await get(cl.outsider, "/api/v1/social-groups/discover");
        const row = (disc.items as { id: string }[]).find((x) => x.id === g1);
        info("outsider: discover lists the no-summary group", row ? `yes, keys=${Object.keys(row).join(",")}` : "no (not listed without a public summary)");
        check("outsider: discovery response never carries the description", !JSON.stringify(disc).includes(privateText));
        check("outsider: groups.discover (adapter) text does not contain the description", !(await R.outsider.groups.discover("", "all")).some((p) => JSON.stringify(p).includes(privateText)));
        check("outsider: access to the group is not a membership", (await R.outsider.groups.access(g1)).kind !== "member");
        // ledgerCurrency: none at create, patch before an activity, then lock.
        const acc = await O.groups.access(g1);
        if (acc.kind === "member") check("group without a chosen currency: ledgerCurrency null, unlocked", acc.group.ledgerCurrency === null && acc.group.currencyLocked === false, `${acc.group.ledgerCurrency}/${acc.group.currencyLocked}`);
        await must("org: patch group ledgerCurrency EUR before any activity", () => O.groups.updateSettings(g1, { ledgerCurrency: "EUR" }));
        const acc2 = await O.groups.access(g1);
        if (acc2.kind === "member") check("patched ledgerCurrency persisted", acc2.group.ledgerCurrency === "EUR", `${acc2.group.ledgerCurrency}/${acc2.group.currencyLocked}`);
        const act = await must("org: create group activity", () =>
          O.activities.create({ title: `P07 gact ${suffix}`, template: "blank", groupId: g1, startDay: addDaysToDay(today, 5), endDay: addDaysToDay(today, 5), startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", guestIds: [], withPoll: false, clientOpId: `p07-ga-${suffix}` }),
        );
        if (act) {
          const rawA = await get(cl.org, "/api/v1/social-activities/{id}", { path: { id: act } });
          info("group activity ledger", `ledgerCurrency=${rawA.ledgerCurrency} ledgerLocked=${rawA.ledgerLocked}`);
          const rawG2 = await get(cl.org, "/api/v1/social-groups/{id}", { path: { id: g1 } });
          info("group after its first activity", `ledgerCurrency=${rawG2.ledgerCurrency} ledgerLocked=${rawG2.ledgerLocked}`);
          try {
            await O.groups.updateSettings(g1, { ledgerCurrency: "USD" });
            info("patch currency after an activity exists", `allowed; ledgerLocked=${(await get(cl.org, "/api/v1/social-groups/{id}", { path: { id: g1 } })).ledgerLocked}`);
          } catch (error) {
            log.push({ step: "patch currency after an activity exists", result: `EXPECTED REFUSAL? ${detail(error)}` });
          }
        }
      }
      const g2 = await must("org: create discoverable group WITH typed publicSummary and ledgerCurrency IRR", () =>
        O.groups.create({ name: `P07 disc2 ${suffix}`, description: privateText + "-2", publicSummary: `Public blurb ${suffix}`, topic: "other", currency: "irr", ledgerCurrency: "IRR", visibility: "discoverable", inviteIds: [], clientOpId: `p07-d2-${suffix}` }),
      );
      if (g2) {
        const rawG = await get(cl.org, "/api/v1/social-groups/{id}", { path: { id: g2 } });
        check("groups.create persisted publicSummary, ledgerCurrency IRR, ledgerLocked false", rawG.publicSummary === `Public blurb ${suffix}` && rawG.ledgerCurrency === "IRR" && rawG.ledgerLocked === false, `summary=${rawG.publicSummary} ccy=${rawG.ledgerCurrency} locked=${rawG.ledgerLocked}`);
        const disc = await get(cl.outsider, "/api/v1/social-groups/discover");
        const row = (disc.items as { id: string; [k: string]: unknown }[]).find((x) => x.id === g2);
        check("outsider: discovery shows name + public summary", !!row && row.name === `P07 disc2 ${suffix}` && row.publicSummary === `Public blurb ${suffix}`, row ? `keys=${Object.keys(row).join(",")}` : "not listed");
        check("outsider: discovery omits the description", !JSON.stringify(disc).includes(privateText + "-2"));
        const adapter = (await R.outsider.groups.discover("", "all")).find((p) => p.id === g2);
        check("adapter discover: description field is the public summary", adapter?.description === `Public blurb ${suffix}`);
      }
      const g3 = await must("org: create PRIVATE group with typed publicSummary (must not be sent)", () =>
        O.groups.create({ name: `P07 priv ${suffix}`, description: "d", publicSummary: "should-not-leak", topic: "other", currency: "irr", visibility: "private", inviteIds: [], clientOpId: `p07-d3-${suffix}` }),
      );
      if (g3) {
        const disc = await get(cl.outsider, "/api/v1/social-groups/discover");
        check("outsider: private group never in discovery", !(disc.items as { id: string }[]).some((x) => x.id === g3) && !JSON.stringify(disc).includes("should-not-leak"));
        const rawG = await get(cl.org, "/api/v1/social-groups/{id}", { path: { id: g3 } });
        check("private group: publicSummary empty", !rawG.publicSummary, JSON.stringify(rawG.publicSummary));
        await refused("outsider: access private group", async () => {
          const x = await R.outsider.groups.access(g3);
          if (x.kind === "member") return;
          throw new SocialError("not-found", x.kind);
        });
      }
    });

    for (const who of Object.keys(sessions) as Who[]) sessions[who].end();
    const counts = (prefix: string) => log.filter((l) => l.result.startsWith(prefix)).length;
    log.push({ step: "SUMMARY", result: `PASS=${counts("PASS")} FAIL=${counts("FAIL")} EXPECTED REFUSAL=${counts("EXPECTED")} INFO=${counts("INFO")}` });
    const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
    console.log(report);
    expect(failures).toEqual([]);
  });
});

import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated P06-C live check (CO-5 resource management) against the LOCAL isolated Backend with synthetic accounts and the
 * real Client adapters. Every prerequisite is made through the same repository methods the screens call.
 * API_LIVE_P06C_ACCOUNTS = JSON file { owner, approver, member, manager, outsider } of { email, password }.
 * LIVE_REPORT=<file> keeps the step log. Never run against production; never run automatically.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P06C_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const detail = (error: unknown) =>
  error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : error instanceof RepositoryError ? `${error.code}: ${error.message}` : String(error);
const note = (step: string, result: string) => log.push({ step, result });
const fail = (step: string, why: string) => {
  note(step, `FAIL ${why}`);
  failures.push(`${step}: ${why}`);
};
async function must<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T> {
  try {
    const value = await run();
    note(step, `PASS${info ? ` ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    fail(step, detail(error));
    throw error;
  }
}
async function refused(step: string, run: () => Promise<unknown>, code?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const got = error instanceof RepositoryError ? error.code : error instanceof ApiHttpError ? String(error.status) : "?";
    if (code && got !== code) fail(step, `refused with ${detail(error)}, expected ${code}`);
    else note(step, `PASS (refused: ${detail(error)})`);
  }
}
const check = (step: string, ok: boolean, info = "") => (ok ? note(step, `PASS${info ? ` ${info}` : ""}`) : fail(step, info || "check failed"));
const at = (day: string, time: string) => new Date(`${day}T${time}:00.000Z`).toISOString();
const plusDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!liveConfigured || !accounts)("P06-C Company resources (live, isolated Backend)", () => {
  it("CO-5 journeys", async () => {
    const names = ["owner", "approver", "member", "manager", "outsider"] as const;
    const sessions = {} as Record<(typeof names)[number], Awaited<ReturnType<typeof liveSession>>>;
    for (const who of names) {
      for (let attempt = 0; ; attempt++) {
        try {
          sessions[who] = await liveSession(accounts![who]!);
          break;
        } catch (error) {
          if (!(error instanceof ApiHttpError) || error.status !== 429 || attempt >= 8) throw error; // sign-in is limited per 10 s
          await new Promise((resolve) => setTimeout(resolve, 6000));
        }
      }
    }
    const throttled = (repo: CompanyRepository) =>
      new Proxy(repo, {
        get: (target, name) => {
          const member = (target as unknown as Record<string | symbol, unknown>)[name];
          if (typeof member !== "function") return member;
          const write = /^(save|create|submit|decide|set|withdraw|invite|accept|update|add|retire|allocate|cancel|return|issue|schedule|change|publish|archive|rename)/.test(String(name));
          return async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, write ? 4500 : 250));
            return (member as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });
    const R = Object.fromEntries(Object.entries(sessions).map(([key, value]) => [key, throttled(createApiCompanyRepository(value.client))])) as Record<(typeof names)[number], CompanyRepository>;
    const suffix = Date.now().toString(36).slice(-5);
    const today = sessions.owner.today;
    const day1 = plusDays(today, 3);
    const day2 = plusDays(today, 4);
    let cid = "";
    try {
      // ── Setup through the Client's own flows ──
      const created = await must("setup owner creates the Company", () => R.owner.create({ name: `P06C ${suffix}`, legalName: `P06C ${suffix} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] }));
      cid = created.id;
      const join = async (who: (typeof names)[number], role: "admin" | "member" | "manager", departmentId = "") => {
        const before = new Set((await R[who].invitations()).map((entry) => entry.id));
        const stage = async <T,>(name: string, run: () => Promise<T>) => run().catch((error: unknown) => { throw new Error(`${who} ${name}: ${detail(error)}`); });
        await stage("invite", () => R.owner.invite(cid, { email: accounts![who]!.email, role, departmentId, position: "", supervisorId: null }));
        const offer = (await stage("list", () => R[who].invitations())).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`${who}: no invitation`);
        await stage("accept", () => R[who].acceptInvitation(offer.id));
        await new Promise((resolve) => setTimeout(resolve, 1200));
      };
      const ops = (await R.owner.departments(cid)).find((entry) => entry.name === "Ops")!;
      await must("setup approver joins as Org Admin", () => join("approver", "admin"));
      await must("setup member joins", () => join("member", "member"));
      await must("setup manager joins as member", () => join("manager", "member"));
      await must("setup manager is Dept Manager of Ops", () => join("manager", "manager", ops.id));

      // ── Types, workflow, resources ──
      const type = await must("owner creates a type at the root", () => R.owner.createResourceType(cid, null, "Laptop"));
      await must("owner renames the type", () => R.owner.renameResourceType!(cid, null, type.id, "Notebook"));
      check("the type list shows the new title", (await R.owner.resourceTypeRows!(cid)).some((row) => row.id === type.id && row.title === "Notebook"));
      await refused("a member cannot create a type", () => R.member.createResourceType(cid, null, "Nope"), "forbidden");
      await must("manager creates a type in Ops", () => R.manager.createResourceType(cid, ops.id, "Ops kit"));
      await refused("manager cannot create a type at the root", () => R.manager.createResourceType(cid, null, "Root kit"), "forbidden");

      const laptop = await must("owner adds a resource (type + tag)", () => R.owner.addResource(cid, { name: `MacBook ${suffix}`, tag: `MB-${suffix}`, typeId: type.id, departmentId: null }));
      await refused("a duplicate asset tag is refused", () => R.owner.addResource(cid, { name: "Dup", tag: `MB-${suffix}`, typeId: type.id, departmentId: null }), "conflict");
      const day = { startAt: at(day1, "09:00"), endAt: at(day1, "17:00") };
      await refused("a request without a published workflow is refused (never bypassed)", () => R.member.submitResourceRequest!(cid, null, laptop.id, { actionId: crypto.randomUUID(), ...day, reason: "Demo" }), "conflict");

      const draft = await must("owner creates a draft path: one step, Org Admin", () => R.owner.createResourceWorkflow!(cid, null, { actionId: crypto.randomUUID(), typeId: type.id, steps: [{ roles: ["ORG_ADMIN"] }] }));
      // The Backend answers 403 (confirmed directly); the adapter reads a forbidden list as empty, never as data.
      check("a member reads no workflows (Backend 403, adapter: empty)", (await R.member.resourceWorkflows!(cid, null, type.id)).length === 0);
      const saved = await must("owner edits the draft (two steps)", () => R.owner.saveResourceWorkflow!(cid, null, draft.id, [{ roles: ["ORG_ADMIN"] }, { roles: ["OWNER"] }]));
      check("the draft has two steps", saved.steps.length === 2);
      await must("owner publishes it", () => R.owner.publishResourceWorkflow!(cid, null, draft.id), (row) => row.state);
      await refused("a published version cannot be edited", () => R.owner.saveResourceWorkflow!(cid, null, draft.id, [{ roles: ["OWNER"] }]), "conflict");

      // ── Request → two-step approval → allocation ──
      const q = await must("member requests the laptop", () => R.member.submitResourceRequest!(cid, null, laptop.id, { actionId: crypto.randomUUID(), ...day, reason: "Demo" }));
      const memberView = (await R.member.resourceRequestRows!(cid)).find((row) => row.id === q.id);
      check("the requester sees it pending and cannot decide", memberView?.state === "pending" && memberView.canDecide === false && memberView.mine);
      await refused("the requester cannot approve", () => R.member.decide(cid, q.id, "approved", null));
      await refused("rejecting without a reason is refused", () => R.approver.decide(cid, q.id, "rejected", ""), "invalid");
      const approverView = (await R.approver.resourceRequestRows!(cid)).find((row) => row.id === q.id);
      check("the Org Admin may decide step 1", approverView?.canDecide === true);
      await refused("the owner cannot decide a step that lists only Org Admin", () => R.owner.decide(cid, q.id, "approved", null));
      await must("approver approves step 1 (through the one decision method)", () => R.approver.decide(cid, q.id, "approved", null));
      const afterOne = (await R.owner.resourceRequestRows!(cid, "pending")).find((row) => row.id === q.id);
      check("it moved to step 2 (Owner)", afterOne?.step === 1 && afterOne.canDecide === true);
      await must("owner approves step 2", () => R.owner.decide(cid, q.id, "approved", null));
      const approved = (await R.member.resourceRequestRows!(cid, "approved")).find((row) => row.id === q.id);
      check("approved request carries an allocation id", Boolean(approved?.allocationId));
      const history = await R.member.resourceRequestHistory!(cid, null, q.id);
      check("history lists submit and two approvals", history.filter((event) => event.kind === "approve").length === 2 && history[0]?.kind === "submit");
      const allocations = await R.owner.resourceAllocations!(cid, null, laptop.id);
      check("the allocation exists for the requester", allocations.some((row) => row.id === approved?.allocationId && row.state === "allocated"));
      await refused("a new request over the booked window is refused (server overlap rule)", () => R.member.submitResourceRequest!(cid, null, laptop.id, { actionId: crypto.randomUUID(), ...day, reason: "Overlap" }), "conflict");
      await refused("retire is refused while the booking is open", () => R.owner.retireResourceRow!(cid, null, laptop.id), "conflict");
      await refused("a member cannot cancel a booking", () => R.member.cancelAllocation!(cid, null, approved!.allocationId!), "forbidden");
      await must("owner cancels the booking", () => R.owner.cancelAllocation!(cid, null, approved!.allocationId!));
      await refused("a canceled booking cannot be cancelled again", () => R.owner.cancelAllocation!(cid, null, approved!.allocationId!), "conflict");

      // ── Withdraw and reject ──
      const w = await must("member sends another request", () => R.member.submitResourceRequest!(cid, null, laptop.id, { actionId: crypto.randomUUID(), startAt: at(day2, "09:00"), endAt: at(day2, "10:00"), reason: "Later" }));
      await must("member withdraws it", () => R.member.withdrawResourceRequest(cid, w.id));
      const r = await must("member sends one to be rejected", () => R.member.submitResourceRequest!(cid, null, laptop.id, { actionId: crypto.randomUUID(), startAt: at(day2, "11:00"), endAt: at(day2, "12:00"), reason: "Reject me" }));
      await must("approver rejects with a reason", () => R.approver.decide(cid, r.id, "rejected", "Not now"));
      check("states read withdrawn and rejected", (await R.member.resourceRequestRows!(cid)).filter((row) => ["withdrawn", "rejected"].includes(row.state)).length >= 2);

      // ── Edit, room, direct allocation, title ──
      await must("owner edits title and description", () => R.owner.updateResourceRow!(cid, null, laptop.id, { title: `MacBook Pro ${suffix}`, description: "14 inch" }));
      const hall = await must("owner adds a room resource", () => R.owner.addResource(cid, { name: `Hall ${suffix}`, tag: `HL-${suffix}`, typeId: type.id, departmentId: null }));
      await must("owner makes it a room (seats 12, floor 2)", () => R.owner.setRoomProfile!(cid, null, hall.id, { seats: 12, floor: "2" }));
      const rooms = await must("rooms read", () => R.member.roomRows!(cid, day1));
      check("the room shows the entered seats and floor", rooms.some((room) => room.id === hall.id && room.seats === 12 && room.floor === "2"));
      const members = await R.owner.scopeMembers!(cid, null);
      const me = members.find((entry) => entry.accessId === memberView?.requesterAccessId)!;
      const booking = await must("owner books the room for a member (direct allocation)", () => R.owner.allocateResource!(cid, null, hall.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, startAt: at(day1, "09:00"), endAt: at(day1, "10:00") }));
      await refused("an overlapping direct booking is refused", () => R.owner.allocateResource!(cid, null, hall.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, startAt: at(day1, "09:30"), endAt: at(day1, "10:30") }), "conflict");
      await refused("a member cannot book directly", () => R.member.allocateResource!(cid, null, hall.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, startAt: at(day1, "13:00"), endAt: at(day1, "14:00") }), "forbidden");
      await must("the booker sets the title", () => R.member.setAllocationTitle!(cid, null, booking.id, { title: "Standup", shared: false }));
      await refused("someone else cannot set the title", () => R.owner.setAllocationTitle!(cid, null, booking.id, { title: "Hijack", shared: true }));
      await must("owner cancels the room booking", () => R.owner.cancelAllocation!(cid, null, booking.id));

      // ── Custody and maintenance (equipment only) ──
      await refused("a room cannot be handed over", () => R.owner.issueCustody!(cid, null, hall.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, expectedReturnAt: null }), "conflict");
      const kit = await must("owner adds equipment for custody", () => R.owner.addResource(cid, { name: `Phone ${suffix}`, tag: `PH-${suffix}`, typeId: type.id, departmentId: null }));
      const custody = await must("owner hands it over", () => R.owner.issueCustody!(cid, null, kit.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, expectedReturnAt: null }));
      await refused("a second hand-over while held is refused", () => R.owner.issueCustody!(cid, null, kit.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, expectedReturnAt: null }), "conflict");
      await refused("a booking is refused while in custody", () => R.owner.allocateResource!(cid, null, kit.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, startAt: at(day2, "09:00"), endAt: at(day2, "10:00") }), "conflict");
      await must("owner marks it returned", () => R.owner.returnCustody!(cid, null, kit.id, custody.id));
      const job = await must("owner schedules maintenance", () => R.owner.scheduleMaintenance!(cid, null, kit.id, { actionId: crypto.randomUUID(), kind: "Battery", reason: null, scheduledAt: at(day2, "09:00"), responsible: { accessId: me.accessId, generation: me.generation } }));
      await refused("a booking is refused during open maintenance", () => R.owner.allocateResource!(cid, null, kit.id, { actionId: crypto.randomUUID(), member: { accessId: me.accessId, generation: me.generation }, startAt: at(day2, "13:00"), endAt: at(day2, "14:00") }), "conflict");
      await must("maintenance starts", () => R.owner.changeMaintenanceState!(cid, null, kit.id, job.id, "in-progress"));
      await must("maintenance completes", () => R.owner.changeMaintenanceState!(cid, null, kit.id, job.id, "completed"));
      await refused("a completed record cannot change again", () => R.owner.changeMaintenanceState!(cid, null, kit.id, job.id, "canceled"), "conflict");
      await must("owner retires the spare equipment", () => R.owner.retireResourceRow!(cid, null, kit.id));

      // ── Availability (member capacity input) and usage ──
      const mine = (await R.member.scopeMembers!(cid, null)).find((entry) => entry.accessId === me.accessId)!;
      const slot = await must("a member records their own availability", () => R.member.createMemberAvailability!(cid, null, { actionId: crypto.randomUUID(), member: { accessId: mine.accessId, generation: mine.generation }, date: day1, timezone: "Asia/Tehran", availableMinutes: 240 }));
      await must("and updates it", () => R.member.updateMemberAvailability!(cid, null, slot, 300));
      check("the owner reads the updated minutes", (await R.owner.memberAvailability!(cid, null)).some((row) => row.id === slot.id && row.availableMinutes === 300));
      const usage = await must("owner reads the usage report", () => R.owner.resourceUsage!(cid, null, { from: at(today, "00:00"), to: at(plusDays(today, 10), "00:00") }));
      check("usage lines carry observed flags", usage.every((line) => typeof line.occupancyObserved === "boolean"));
      await refused("a member cannot read the usage report", () => R.member.resourceUsage!(cid, null, { from: at(today, "00:00"), to: at(plusDays(today, 10), "00:00") }), "forbidden");
      await refused("an outsider cannot read resources", () => R.outsider.resourceRows!(cid));
    } catch (error) {
      note("journey stopped", detail(error));
    }
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, log.map((entry) => `${entry.result.padEnd(5)} ${entry.step}`).join("\n"));
    if (failures.length) throw new Error(`${failures.length} failed:\n${failures.join("\n")}`);
  }, 1_800_000);
});

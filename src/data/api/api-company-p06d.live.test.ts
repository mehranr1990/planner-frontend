/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { revisionTag } from "./api-shared";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated P06-D live verification (staff privacy, governance, reporting: 23 operations) against the LOCAL isolated Backend
 * with synthetic accounts. Part 1 goes through the raw HTTP operations of the typed client (same transport as the adapters, one
 * success and the refusals per role and per operation); part 2 is a marked section for the real Client adapters.
 *
 *   API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN API_LIVE_EMAIL API_LIVE_PASSWORD   (as every *.live.test.ts, see live-support.ts)
 *   API_LIVE_P06C_ACCOUNTS (or API_LIVE_P06D_ACCOUNTS) = JSON file { owner, approver, manager, member, member2, outsider } of { email, password }
 *   LIVE_REPORT=<file> keeps the PASS / FAIL / INFO step log (P06D_live_report.txt style).
 *
 * Roles: owner = Company Owner, approver = Org Admin, manager = Dept Manager of Ops, member2 = Dept Manager of Sales (the "other
 * department" manager; at root it is a plain member), member = Member (also takes a plain seat in Ops when the server allows it),
 * outsider = not a member of the Company. Owner and Org Admin hold NO seat in Ops/Sales (department isolation).
 * Expected outcomes come from P06D_permission_review.md (static review); a FAIL means the Backend differs from that review.
 * The scratch retention fixture (SYNTHETIC-SCRATCH-FIXTURE) and the isolated Backend are the caller's setup, exactly as in P06-C.
 * Never run against production; never run automatically; run one file at a time (sign-in is limited to 3 per 10 s).
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P06D_ACCOUNTS ?? process.env.API_LIVE_P06C_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const note = (step: string, result: string) => log.push({ step, result });
const fail = (step: string, why: string) => {
  note(step, `FAIL ${why}`);
  failures.push(`${step}: ${why}`);
};
const info = (step: string, why: string) => note(step, `INFO ${why}`);
const check = (step: string, ok: boolean, why = "") => (ok ? note(step, `PASS${why ? ` ${why}` : ""}`) : fail(step, why || "check failed"));
const detail = (error: unknown) =>
  error instanceof ApiHttpError
    ? `HTTP ${error.status} ${error.code ?? ""}`
    : error instanceof RepositoryError
      ? `${error.code}: ${error.message}`
      : String(error);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const plusDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const uuid = () => crypto.randomUUID();

const names = ["owner", "approver", "manager", "member", "member2", "outsider"] as const;
type Who = (typeof names)[number];
type Res = { status: number; data: any; code: string | undefined; etag: string | undefined; headers: Headers | undefined };
type Raw = {
  request: (
    method: string,
    path: string,
    init?: Record<string, unknown>,
  ) => Promise<{ data: unknown; status: number; etag: string | undefined; headers: Headers }>;
};
/** "AARRRR" = owner, approver, manager, member, member2, outsider: A allowed, R refused. */
const exp = (letters: string) => Object.fromEntries(names.map((who, index) => [who, letters[index] === "A"])) as Record<Who, boolean>;

const C = "/api/v1/companies/{id}";
const X = `${C}/contexts/{scopeId}`;

describe.skipIf(!liveConfigured || !accounts)("P06-D staff privacy, governance and reporting (live, isolated Backend)", () => {
  it("23 operations x roles, then adapters", async () => {
    const sessions = {} as Record<Who, Awaited<ReturnType<typeof liveSession>>>;
    for (const who of names) {
      for (let attempt = 0; ; attempt++) {
        try {
          sessions[who] = await liveSession(accounts![who]!);
          break;
        } catch (error) {
          if (!(error instanceof ApiHttpError) || error.status !== 429 || attempt >= 8) throw error;
          await sleep(6000);
        }
      }
    }
    const rawOf = (who: Who) => sessions[who].client as unknown as Raw;

    /** One raw call; never throws for an HTTP answer. Writes are paced (rate limits), 429 is retried. */
    async function http(
      who: Who,
      method: "get" | "post" | "put" | "patch",
      path: string,
      init: Record<string, unknown> = {},
    ): Promise<Res> {
      await sleep(method === "get" ? 250 : 4500);
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await rawOf(who).request(method, path, init);
          return { status: response.status, data: response.data, code: undefined, etag: response.etag, headers: response.headers };
        } catch (error) {
          if (error instanceof ApiHttpError) {
            if (error.status === 429 && attempt < 4) {
              await sleep(20_000);
              continue;
            }
            return {
              status: error.status,
              data: undefined,
              code: error.code ?? (error.details.map((entry) => entry.code).join(",") || undefined),
              etag: undefined,
              headers: undefined,
            };
          }
          throw error;
        }
      }
    }
    const holdCode = "SENSITIVE_ERASURE_DISPOSITION_REQUIRED";
    const tag = (res: Res) => `HTTP ${res.status}${res.code ? ` ${res.code}` : ""}`;
    /** Allowed: a 2xx. A retention-hold 409 is reported as INFO, never as a pass. */
    const ok = (step: string, res: Res, holdIsFailure = false) => {
      if (res.status >= 200 && res.status < 300) note(step, `PASS (${tag(res)})`);
      else if (!holdIsFailure && res.status === 409 && res.code?.includes(holdCode)) info(step, `retention hold blocks it (${tag(res)})`);
      else fail(step, `${tag(res)} (expected success)`);
    };
    /** Refused: 403 or 404, never a 2xx. */
    const deny = (step: string, res: Res) => {
      if (res.status === 403 || res.status === 404) note(step, `PASS (refused: ${tag(res)})`);
      else if (res.status >= 200 && res.status < 300) fail(step, `allowed (${tag(res)}), expected a refusal`);
      else fail(step, `${tag(res)} (expected 403 or 404)`);
    };
    const status = (step: string, res: Res, want: number, code?: string) =>
      check(step, res.status === want && (!code || (res.code ?? "").includes(code)), `${tag(res)} (expected ${want}${code ? ` ${code}` : ""})`);
    /** Run one operation as each role; refusals first so a successful write cannot change what a refusal sees. */
    /** `strict`: a retention-hold 409 is a failure here (audit and operations reads keep working under a hold). */
    async function sweep(step: string, who: Record<Who, boolean>, run: (w: Who) => Promise<Res>, strict = false) {
      const out = {} as Record<Who, Res>;
      for (const w of [...names].sort((a, b) => Number(who[a]) - Number(who[b]))) {
        out[w] = await run(w);
        if (who[w]) ok(`${step} / ${w} allowed`, out[w], strict);
        else deny(`${step} / ${w} refused`, out[w]);
      }
      return out;
    }
    const noPersonalData = (step: string, value: unknown) => {
      const text = JSON.stringify(value instanceof Blob ? "" : value).toLowerCase();
      const leaked = names.filter((who) => text.includes(accounts![who]!.email.toLowerCase()));
      check(`${step} carries no account e-mail`, leaked.length === 0, leaked.length ? `leaks ${leaked.join(",")}` : "");
    };

    const throttled = (repo: CompanyRepository) =>
      new Proxy(repo, {
        get: (target, name) => {
          const member = (target as unknown as Record<string | symbol, unknown>)[name];
          if (typeof member !== "function") return member;
          const write = /^(save|create|submit|decide|set|remove|invite|accept|update|add|publish)/.test(String(name));
          return async (...args: unknown[]) => {
            await sleep(write ? 4500 : 250);
            return (member as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });
    const R = Object.fromEntries(names.map((who) => [who, throttled(createApiCompanyRepository(sessions[who].client))])) as Record<Who, CompanyRepository>;
    const suffix = Date.now().toString(36).slice(-5);
    const today = sessions.owner.today;
    const fromDate = plusDays(today, -30);
    const toDate = plusDays(today, 1);
    const reportQuery = { fromDate, toDate, timezone: "UTC" };
    const range = { from: `${fromDate}T00:00:00.000Z`, to: `${toDate}T00:00:00.000Z` };
    let cid = "";
    let rootScope = "";

    try {
      // ═══ Setup through the Client's own flows (same as P06-C) ═══
      const company = await R.owner.create({
        name: `P06D ${suffix}`,
        legalName: `P06D ${suffix} LLC`,
        currency: "toman",
        fiscalStartMonth: 1,
        departments: ["Ops", "Sales"],
      });
      note("setup owner creates the Company (Ops, Sales)", "PASS");
      cid = company.id;
      const join = async (who: Who, role: "admin" | "member" | "manager", departmentId = "") => {
        const before = new Set((await R[who].invitations()).map((entry) => entry.id));
        await R.owner.invite(cid, { email: accounts![who]!.email, role, departmentId, position: "", supervisorId: null });
        const offer = (await R[who].invitations()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`${who}: no invitation`);
        await R[who].acceptInvitation(offer.id);
        await sleep(1200);
      };
      const departments = await R.owner.departments(cid);
      const ops = departments.find((entry) => entry.name === "Ops")!;
      const sales = departments.find((entry) => entry.name === "Sales")!;
      await join("approver", "admin");
      await join("member", "member");
      await join("member2", "member");
      await join("member2", "manager", sales.id);
      await join("manager", "member");
      await join("manager", "manager", ops.id);
      note("setup approver=Org Admin, member, manager=DM Ops, member2=DM Sales", "PASS");
      let memberInOps = false;
      try {
        await join("member", "member", ops.id);
        memberInOps = true;
        note("setup member also takes a plain seat in Ops", "PASS");
      } catch (error) {
        info("setup member also takes a plain seat in Ops", `refused: ${detail(error)} (member has no Ops seat; expectations adjust)`);
      }
      rootScope = (await http("owner", "get", C, { path: { id: cid } })).data.scopeId as string;
      const OPS = ops.id;
      const SALES = sales.id;
      const root = { path: { id: cid, scopeId: rootScope } };
      const inOps = { path: { id: cid, scopeId: OPS } };
      const meIn = async (who: Who, scopeId: string) => {
        const res = await http(who, "get", `${X}/access/me`, { path: { id: cid, scopeId } });
        if (res.status !== 200) throw new Error(`${who}: access/me in ${scopeId} -> ${res.status}`);
        return { accessId: res.data.accessId as string, generation: res.data.generation as number };
      };
      const meRoot = {} as Record<Exclude<Who, "outsider">, { accessId: string; generation: number }>;
      for (const who of ["owner", "approver", "manager", "member", "member2"] as const) meRoot[who] = await meIn(who, rootScope);
      const meOpsManager = await meIn("manager", OPS);
      const meOpsMember = memberInOps ? await meIn("member", OPS) : null;
      note("setup resolved every seat (access/me)", "PASS");

      // ═══ 1. Company level ═══
      // 21 organization-chart
      const charts = await sweep("21 GET organization-chart", exp("AAAAAR"), (w) => http(w, "get", `${C}/organization-chart`, { path: { id: cid } }));
      const nodeOf = (who: Who, id: string) => (charts[who].data?.nodes as any[] | undefined)?.find((node) => node.id === id);
      check("21 manager sees the Ops node (own department)", nodeOf("manager", OPS)?.evidence === "OBSERVED", String(nodeOf("manager", OPS)?.evidence));
      check("21 manager does NOT see the Sales node (no seat)", !nodeOf("manager", SALES));
      check("21 member2 does NOT see the Ops node (no seat)", !nodeOf("member2", OPS));
      check(
        memberInOps ? "21 member sees the Ops node (has a seat)" : "21 member does NOT see the Ops node (no seat)",
        memberInOps ? Boolean(nodeOf("member", OPS)) : !nodeOf("member", OPS),
      );
      info("21 owner view of Ops (no seat)", `evidence=${nodeOf("owner", OPS)?.evidence} memberCount=${nodeOf("owner", OPS)?.memberCount} (review expects RESTRICTED / null)`);
      noPersonalData("21 organization-chart", charts.owner.data);
      // 22 department-transfers/history
      const transfers = await sweep("22 GET department-transfers/history", exp("AARRRR"), (w) =>
        http(w, "get", `${C}/department-transfers/history`, { path: { id: cid }, query: { limit: 10 } }),
      );
      check("22 history is an items page", Array.isArray(transfers.owner.data?.items));
      // 23 security-audit
      const secure = await sweep("23 GET security-audit", exp("AARRRR"), (w) =>
        http(w, "get", `${C}/security-audit`, { path: { id: cid }, query: { limit: 100 } }),
      );
      const secureItems = (secure.owner.data?.items ?? []) as any[];
      check("23 owner sees invitation/membership events from setup", secureItems.length > 0, `${secureItems.length} rows`);
      check(
        "23 only security prefixes, no employee/HR actions",
        secureItems.every((row) => /^(company\.(role|access|approval|finance|recovery|invitation|membership)\.|handover\.|custody\.)/.test(row.action)),
        [...new Set(secureItems.map((row) => String(row.action).split(".").slice(0, 2).join(".")))].join(","),
      );
      noPersonalData("23 security-audit", secure.owner.data);

      // ═══ 2. Employee files (root only). PD-04: with scanning disabled no document can exist; assert the honest refusal ═══
      const subject = meRoot.member.accessId;
      const unknownDoc = uuid();
      const fileRoot = { path: { id: cid, subjectAccessId: subject, documentId: unknownDoc } };
      const EF = `${C}/employee-files/{subjectAccessId}/documents/{documentId}`;
      for (const who of names) {
        const res = await http(who, "get", `${EF}/download`, fileRoot);
        deny(`01 GET download (PD-04: no document, no scanner) / ${who} refused`, res);
      }
      info("01 download success path", "unreachable without MALWARE_SCANNER=clamav and an uploaded, scanned document (PD-04); only refusals are asserted");
      const sealed = await http("owner", "get", `${C}/employee-files/{subjectAccessId}`, { path: { id: cid, subjectAccessId: subject } });
      check("01 Owner has no implicit access: file is sealed", sealed.data?.status === "sealed", `status=${sealed.data?.status}`);
      status("02 POST remove without If-Match is a 400 (checked before access)", await http("owner", "post", `${EF}/remove`, fileRoot), 400);
      const removeInit = { ...fileRoot, header: { "If-Match": revisionTag(1) }, body: {} };
      await sweep("02 POST remove (no HR grant anywhere)", exp("RRRRRR"), (w) => http(w, "post", `${EF}/remove`, removeInit));
      // HR grant: Owner -> Org Admin (never to self). Access passes -> unknown document is a 404, not a 403.
      deny("02 Owner cannot grant HR to themself", await http("owner", "post", `${C}/employee-grants`, {
        path: { id: cid },
        header: { "Idempotency-Key": uuid() },
        body: { id: uuid(), grantee: meRoot.owner, kind: "HR", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      }));
      const grantId = uuid();
      const grant = await http("approver", "post", `${C}/employee-grants`, {
        path: { id: cid },
        header: { "Idempotency-Key": uuid() },
        body: { id: grantId, grantee: meRoot.approver, kind: "HR", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      });
      deny("02 Org Admin cannot issue a grant (Owner only)", grant);
      const issued = await http("owner", "post", `${C}/employee-grants`, {
        path: { id: cid },
        header: { "Idempotency-Key": uuid() },
        body: { id: grantId, grantee: meRoot.approver, kind: "HR", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      });
      ok("02 setup: Owner issues a 1 h HR grant to the Org Admin", issued);
      if (issued.status < 300) {
        status("02 HR holder remove of an unknown document is 404 (access passed, nothing to remove)", await http("approver", "post", `${EF}/remove`, removeInit), 404);
        status("01 HR holder download of an unknown document is 404", await http("approver", "get", `${EF}/download`, fileRoot), 404);
        deny("02 the SUBJECT (SELF is not HR) cannot remove", await http("member", "post", `${EF}/remove`, removeInit));
        ok("02 cleanup: Owner revokes the grant", await http("owner", "post", `${C}/employee-grants/{grantId}/revoke`, { path: { id: cid, grantId }, body: {} }));
        deny("02 after revoke the former HR holder is refused again (403)", await http("approver", "post", `${EF}/remove`, removeInit));
      }

      // ═══ 3. Policy (03 GET, 04 PUT) ═══
      const policyAt = (scopeId: string) => ({ path: { id: cid, scopeId } });
      await sweep("03 GET policy / root", exp("AAAAAR"), (w) => http(w, "get", `${X}/policy`, policyAt(rootScope)));
      const opsPolicy = await sweep("03 GET policy / Ops", exp(`AAA${memberInOps ? "A" : "R"}RR`), (w) => http(w, "get", `${X}/policy`, policyAt(OPS)));
      info("03 Org Admin and Owner read the Ops policy without an Ops seat", `owner ${tag(opsPolicy.owner)}, approver ${tag(opsPolicy.approver)} (review defect D5)`);
      const publish = async (w: Who, scopeId: string, headerOverride?: string) => {
        const version = (await http("owner", "get", `${X}/policy`, policyAt(scopeId))).data?.version ?? 1;
        return http(w, "put", `${X}/policy`, { ...policyAt(scopeId), header: { "If-Match": headerOverride ?? revisionTag(version) }, body: { rules: [] } });
      };
      status("04 PUT policy without If-Match is 400", await http("owner", "put", `${X}/policy`, { ...policyAt(rootScope), body: { rules: [] } }), 400);
      await sweep("04 PUT policy / root", exp("AARRRR"), (w) => publish(w, rootScope));
      await sweep("04 PUT policy / Ops (Dept Manager of Ops is refused: admin-only)", exp("AARRRR"), (w) => publish(w, OPS));
      status("04 PUT policy with a stale If-Match is 409", await publish("owner", rootScope, revisionTag(999999)), 409);

      // ═══ 4. Staff profiles (05 create, 06 work-contact, 07 erase) ═══
      const profileInit = (scopeId: string, profileId: string, revision: number) => ({
        path: { id: cid, scopeId, profileId },
        header: { "If-Match": revisionTag(revision) },
      });
      const createdAtRoot: Record<string, { id: string; revision: number }> = {};
      await sweep("05 POST staff-profiles / root (for member and manager)", exp("AARRRR"), async (w) => {
        const id = uuid();
        const target = w === "approver" ? meRoot.manager : meRoot.member;
        const res = await http(w, "post", `${X}/staff-profiles`, {
          ...root,
          header: { "Idempotency-Key": uuid() },
          body: { id, member: target, position: `P06D ${w}`, supervisor: null, workStatus: "ACTIVE" },
        });
        if (res.status < 300) createdAtRoot[w] = { id, revision: res.data.revision };
        return res;
      });
      const opsCreated: Record<string, { id: string; revision: number; subject: Who }> = {};
      await sweep("05 POST staff-profiles / Ops (Dept Manager of Ops, own department)", exp("RRARRR"), async (w) => {
        const id = uuid();
        const res = await http(w, "post", `${X}/staff-profiles`, {
          ...inOps,
          header: { "Idempotency-Key": uuid() },
          body: { id, member: meOpsManager, position: "Ops lead", supervisor: null, workStatus: "ACTIVE" },
        });
        if (res.status < 300) opsCreated[w] = { id, revision: res.data.revision, subject: "manager" };
        return res;
      });
      void meOpsMember;
      // 06 work-contact: the employee only
      const memberProfile = createdAtRoot.owner;
      if (!memberProfile) fail("06 prerequisite", "no root profile for member");
      else {
        const fresh = async () => (await http("owner", "get", `${X}/staff-profiles/{profileId}`, { path: { id: cid, scopeId: rootScope, profileId: memberProfile.id } })).data;
        for (const w of ["owner", "approver", "manager", "member2", "outsider"] as const)
          deny(`06 PUT work-contact on someone else's profile / ${w} refused`, await http(w, "put", `${X}/staff-profiles/{profileId}/work-contact`, {
            ...profileInit(rootScope, memberProfile.id, memberProfile.revision),
            body: { published: true },
          }));
        const published = await http("member", "put", `${X}/staff-profiles/{profileId}/work-contact`, {
          ...profileInit(rootScope, memberProfile.id, memberProfile.revision),
          body: { published: true },
        });
        ok("06 PUT work-contact / member (self) allowed", published);
        check("06 published work e-mail is the member's own account e-mail", String(published.data?.workEmail ?? "").toLowerCase() === accounts!.member!.email.toLowerCase(), `workEmail=${published.data?.workEmail}`);
        const afterPublish = await fresh();
        const unpublished = await http("member", "put", `${X}/staff-profiles/{profileId}/work-contact`, {
          ...profileInit(rootScope, memberProfile.id, afterPublish?.revision ?? 0),
          body: { published: false },
        });
        ok("06 PUT work-contact unpublish / member (self)", unpublished);
        check("06 unpublished profile shows no work e-mail", unpublished.data?.workEmail == null, `workEmail=${unpublished.data?.workEmail}`);
        status("06 stale If-Match is 409", await http("member", "put", `${X}/staff-profiles/{profileId}/work-contact`, {
          ...profileInit(rootScope, memberProfile.id, 999999),
          body: { published: true },
        }), 409);
        // 07 erase profile: the employee only
        const current = await fresh();
        for (const w of ["owner", "approver", "manager", "member2", "outsider"] as const)
          deny(`07 POST erase on someone else's profile / ${w} refused`, await http(w, "post", `${X}/staff-profiles/{profileId}/erase`, profileInit(rootScope, memberProfile.id, current?.revision ?? 1)));
        status("07 erase with a stale If-Match is 409", await http("member", "post", `${X}/staff-profiles/{profileId}/erase`, profileInit(rootScope, memberProfile.id, 999999)), 409);
        const erased = await http("member", "post", `${X}/staff-profiles/{profileId}/erase`, profileInit(rootScope, memberProfile.id, current?.revision ?? 1));
        ok("07 POST erase / member (self) allowed", erased);
        if (erased.status < 300) {
          check("07 profile is redacted and emptied", Boolean(erased.data?.redactedAt) && erased.data?.position == null && erased.data?.workEmail == null, `redactedAt=${erased.data?.redactedAt}`);
          ok("07 erase is idempotent with the new revision", await http("member", "post", `${X}/staff-profiles/{profileId}/erase`, profileInit(rootScope, memberProfile.id, erased.data.revision)));
          status("06 work-contact on an erased profile is 409", await http("member", "put", `${X}/staff-profiles/{profileId}/work-contact`, {
            ...profileInit(rootScope, memberProfile.id, erased.data.revision),
            body: { published: true },
          }), 409);
        }
      }
      const opsProfile = opsCreated.manager;
      if (opsProfile) {
        for (const w of ["owner", "approver", "member", "member2", "outsider"] as const)
          deny(`07 POST erase of the Ops profile / ${w} refused`, await http(w, "post", `${X}/staff-profiles/{profileId}/erase`, profileInit(OPS, opsProfile.id, opsProfile.revision)));
        ok("07 POST erase of the Ops profile / manager (self) allowed", await http("manager", "post", `${X}/staff-profiles/{profileId}/erase`, profileInit(OPS, opsProfile.id, opsProfile.revision)));
      }

      // ═══ 5. Employee case erase (08): the subject is refused (403); the issuing manager (Owner = author) or the reviewer (Org Admin) may erase ═══
      const caseId = uuid();
      const created = await http("owner", "post", `${X}/employee-cases`, {
        ...root,
        header: { "Idempotency-Key": uuid() },
        body: { id: caseId, subject: meRoot.member, reviewer: meRoot.approver, reason: `P06D scratch case ${suffix}`, evidence: "synthetic" },
      });
      ok("08 setup: Owner (author) opens a case about the member, reviewer = Org Admin", created);
      if (created.status < 300) {
        const caseInit = (revision: number) => ({ path: { id: cid, scopeId: rootScope, caseId }, header: { "If-Match": revisionTag(revision) } });
        const revision = created.data.revision as number;
        for (const w of ["manager", "member2", "outsider"] as const)
          deny(`08 POST erase case / ${w} (not a participant) refused`, await http(w, "post", `${X}/employee-cases/{caseId}/erase`, caseInit(revision)));
        const erased = await http("member", "post", `${X}/employee-cases/{caseId}/erase`, caseInit(revision));
        status("08 POST erase case / member (subject) is refused (403)", erased, 403);
        const after = await http("member", "get", `${X}/employee-cases/{caseId}`, { path: { id: cid, scopeId: rootScope, caseId } });
        check("08 the case is untouched after the refused erase", after.status === 200 && !after.data?.redactedAt, `${tag(after)} redactedAt=${after.data?.redactedAt}`);
        const byAuthor = await http("owner", "post", `${X}/employee-cases/{caseId}/erase`, caseInit(revision));
        ok("08 POST erase case / Owner (the case author) allowed", byAuthor);
        if (byAuthor.status < 300) {
          check("08 case is redacted: reason and evidence emptied", Boolean(byAuthor.data?.redactedAt) && !byAuthor.data?.reason && !byAuthor.data?.evidence, `redactedAt=${byAuthor.data?.redactedAt}`);
          ok("08 a second erase is idempotent", await http("owner", "post", `${X}/employee-cases/{caseId}/erase`, caseInit(byAuthor.data.revision)));
        }
      }

      // ═══ 6. Reporting: 12 operations, 14 analytics, 15/16 KPI, 13 audit, 09-11 exports ═══
      const rootQ = (query: object) => ({ ...root, query });
      const opsQ = (query: object) => ({ ...inOps, query });
      const operationsRoot = await sweep("12 GET reports/operations / root", exp("AARRRR"), (w) => http(w, "get", `${X}/reports/operations`, rootQ(reportQuery)), true);
      const operationsOps = await sweep("12 GET reports/operations / Ops", exp("RRARRR"), (w) => http(w, "get", `${X}/reports/operations`, opsQ(reportQuery)), true);
      check("12 report is scoped (scopeId echoed)", operationsRoot.owner.data?.scopeId === rootScope && operationsOps.manager.data?.scopeId === OPS);
      noPersonalData("12 operations report", [operationsRoot.owner.data, operationsOps.manager.data]);
      status("12 a window over 93 days is 400", await http("owner", "get", `${X}/reports/operations`, rootQ({ ...reportQuery, fromDate: plusDays(today, -200) })), 400);

      const analyticsRoot = await sweep("14 GET reports/department-analytics / root", exp("AARRRR"), (w) => http(w, "get", `${X}/reports/department-analytics`, rootQ(range)));
      await sweep("14 GET reports/department-analytics / Ops", exp("RRARRR"), (w) => http(w, "get", `${X}/reports/department-analytics`, opsQ(range)));
      check("14 analytics carries counts only (privateContentIncluded false)", analyticsRoot.owner.data?.privateContentIncluded === false);

      // 16 / 15 KPI observations
      const kpiBody = (id: string, over: Record<string, unknown> = {}) => ({
        id,
        metric: "P06D scratch",
        source: "synthetic",
        unit: "pct",
        value: "12.5",
        periodStart: `${plusDays(today, -3)}T00:00:00.000Z`,
        periodEnd: `${plusDays(today, -2)}T00:00:00.000Z`,
        ...over,
      });
      const kpiOps = uuid();
      const kpiRoot = uuid();
      const kpiKey = uuid();
      await sweep("16 POST kpi-observations / Ops", exp("RRARRR"), (w) =>
        http(w, "post", `${X}/reports/kpi-observations`, { ...inOps, header: { "Idempotency-Key": w === "manager" ? kpiKey : uuid() }, body: kpiBody(w === "manager" ? kpiOps : uuid()) }),
      );
      await sweep("16 POST kpi-observations / root", exp("AARRRR"), (w) =>
        http(w, "post", `${X}/reports/kpi-observations`, { ...root, header: { "Idempotency-Key": uuid() }, body: kpiBody(w === "owner" ? kpiRoot : uuid()) }),
      );
      const replay = await http("manager", "post", `${X}/reports/kpi-observations`, { ...inOps, header: { "Idempotency-Key": kpiKey }, body: kpiBody(kpiOps) });
      check("16 replay with the same Idempotency-Key does not duplicate", replay.status < 300 && replay.data?.id === kpiOps, tag(replay));
      status("16 a period ending in the future is 409", await http("manager", "post", `${X}/reports/kpi-observations`, {
        ...inOps,
        header: { "Idempotency-Key": uuid() },
        body: kpiBody(uuid(), { periodStart: `${plusDays(today, 1)}T00:00:00.000Z`, periodEnd: `${plusDays(today, 5)}T00:00:00.000Z` }),
      }), 409);
      info("16 future-period refusal reason", "the Backend answers a bare 409 (FUTURE_OBSERVATION_FORBIDDEN is not on the public reason allowlist); the adapter maps it by status");
      status("16 a malformed value is 400", await http("manager", "post", `${X}/reports/kpi-observations`, { ...inOps, header: { "Idempotency-Key": uuid() }, body: kpiBody(uuid(), { value: "12,5" }) }), 400);
      const opsList = await sweep("15 GET kpi-observations / Ops", exp("RRARRR"), (w) => http(w, "get", `${X}/reports/kpi-observations`, opsQ({ ...range, limit: 50 })));
      const rootList = await sweep("15 GET kpi-observations / root", exp("AARRRR"), (w) => http(w, "get", `${X}/reports/kpi-observations`, rootQ({ ...range, limit: 50 })));
      const ids = (res: Res) => ((res.data?.items ?? []) as any[]).map((row) => row.id);
      check("15 Ops list holds the Ops observation and not the root one", ids(opsList.manager).includes(kpiOps) && !ids(opsList.manager).includes(kpiRoot));
      check("15 root list holds the root observation and not the Ops one (isolation)", ids(rootList.owner).includes(kpiRoot) && !ids(rootList.owner).includes(kpiOps));

      // 09-11 exports
      const exportIds: Record<string, string> = {};
      const exportAs = async (w: Who, scopeId: string, dataset: string, format: "JSON" | "CSV") =>
        http(w, "post", `${X}/exports`, { path: { id: cid, scopeId }, body: { ...reportQuery, dataset, format } });
      const rootExports = await sweep("10 POST exports / root (OPERATIONS JSON)", exp("AARRRR"), (w) => exportAs(w, rootScope, "OPERATIONS", "JSON"));
      const opsExports = await sweep("10 POST exports / Ops (OPERATIONS JSON)", exp("RRARRR"), (w) => exportAs(w, OPS, "OPERATIONS", "JSON"));
      exportIds.rootOwner = rootExports.owner.headers?.get("X-Export-Id") ?? "";
      exportIds.opsManager = opsExports.manager.headers?.get("X-Export-Id") ?? "";
      check("10 export is a no-store, nosniff attachment with X-Export-Id", Boolean(exportIds.rootOwner) && rootExports.owner.headers?.get("Cache-Control")?.includes("no-store") === true && rootExports.owner.headers?.get("X-Content-Type-Options") === "nosniff", `id=${exportIds.rootOwner}`);
      noPersonalData("10 operations export bodies", [rootExports.owner.data, opsExports.manager.data]);
      for (const [dataset, format] of [["OPERATIONS", "CSV"], ["KNOWLEDGE", "JSON"], ["FINANCE", "JSON"], ["PORTFOLIO", "JSON"], ["AUDIT", "JSON"]] as const) {
        const res = await exportAs("owner", rootScope, dataset, format);
        ok(`10 owner exports ${dataset} ${format} (root)`, res);
        if (res.status < 300) {
          exportIds[`${dataset}${format}`] = res.headers?.get("X-Export-Id") ?? "";
          noPersonalData(`10 ${dataset} export`, res.data instanceof Blob ? await res.data.text() : res.data);
          if (format === "CSV") check("10 CSV export is text/csv", (res.headers?.get("Content-Type") ?? "").startsWith("text/csv"), res.headers?.get("Content-Type") ?? "");
        }
      }
      deny("10 Dept Manager of Ops cannot export AUDIT of root", await exportAs("manager", rootScope, "AUDIT", "JSON"));
      const opsAudit = await exportAs("manager", OPS, "AUDIT", "JSON");
      ok("10 Dept Manager of Ops exports AUDIT of Ops", opsAudit);
      status("10 a window over 93 days is 400", await http("owner", "post", `${X}/exports`, { ...root, body: { ...reportQuery, fromDate: plusDays(today, -200), dataset: "OPERATIONS", format: "JSON" } }), 400);
      const listRoot = await sweep("09 GET exports / root", exp("AARRRR"), (w) => http(w, "get", `${X}/exports`, rootQ({ limit: 50 })));
      const listOps = await sweep("09 GET exports / Ops", exp("RRARRR"), (w) => http(w, "get", `${X}/exports`, opsQ({ limit: 50 })));
      const rootIds = ids(listRoot.owner);
      check("09 root list holds the root export, not the Ops export (isolation)", rootIds.includes(exportIds.rootOwner) && !rootIds.includes(exportIds.opsManager), `${rootIds.length} rows`);
      check("09 Ops list holds the Ops export, not the root export", ids(listOps.manager).includes(exportIds.opsManager) && !ids(listOps.manager).includes(exportIds.rootOwner));
      check("09 nothing is stored: every row has downloadAvailable=false", [...((listRoot.owner.data?.items ?? []) as any[]), ...((listOps.manager.data?.items ?? []) as any[])].every((row) => row.downloadAvailable === false && row.state === "PUBLISHED"));
      const one = (scopeId: string, exportId: string) => ({ path: { id: cid, scopeId, exportId } });
      await sweep("11 GET exports/{id} / root", exp("AARRRR"), (w) => http(w, "get", `${X}/exports/{exportId}`, one(rootScope, exportIds.rootOwner)));
      await sweep("11 GET exports/{id} / Ops", exp("RRARRR"), (w) => http(w, "get", `${X}/exports/{exportId}`, one(OPS, exportIds.opsManager)));
      deny("11 an Ops export id under the root scope is 404", await http("owner", "get", `${X}/exports/{exportId}`, one(rootScope, exportIds.opsManager)));
      deny("11 an unknown export id is 404", await http("owner", "get", `${X}/exports/{exportId}`, one(rootScope, uuid())));

      // 13 audit
      const auditRoot = await sweep("13 GET audit / root", exp("AARRRR"), (w) => http(w, "get", `${X}/audit`, rootQ({ limit: 100 })), true);
      const auditOps = await sweep("13 GET audit / Ops", exp("RRARRR"), (w) => http(w, "get", `${X}/audit`, opsQ({ limit: 100 })), true);
      const actions = (res: Res) => ((res.data?.items ?? []) as any[]).map((row) => String(row.action));
      check("13 root audit has rows and holds no employee/HR action", actions(auditRoot.owner).length > 0 && !actions(auditRoot.owner).some((a) => /^company\.(employee|profile)\./.test(a)), `${actions(auditRoot.owner).length} rows`);
      check("13 Ops audit holds no root-only company.create and no employee/HR action", !actions(auditOps.manager).some((a) => a === "company.create" || /^company\.(employee|profile)\./.test(a)), `${actions(auditOps.manager).length} rows`);
      check("13 audit rows expose only id, actorId, action, resourceId, occurredAt (+ display name)", ((auditRoot.owner.data?.items ?? []) as any[]).every((row) => Object.keys(row).every((key) => ["id", "actorId", "action", "resourceId", "occurredAt", "actorDisplayName"].includes(key))));
      noPersonalData("13 audit", [auditRoot.owner.data, auditOps.manager.data]);

      // ═══ 7. Governance: 17-19 access, 20 effective permissions ═══
      await sweep("17 GET access-inventory / root", exp("AARRRR"), (w) => http(w, "get", `${X}/access-inventory`, root));
      await sweep("17 GET access-inventory / Ops (Dept Manager refused even in own department)", exp("RRRRRR"), (w) => http(w, "get", `${X}/access-inventory`, inOps));
      const reviewId = uuid();
      await sweep("19 POST access-reviews / root (RETAIN)", exp("AARRRR"), (w) =>
        http(w, "post", `${X}/access-reviews`, {
          ...root,
          header: { "Idempotency-Key": uuid() },
          body: { id: w === "owner" ? reviewId : uuid(), member: meRoot.member, decision: "RETAIN", reason: `P06D ${w}` },
        }),
      );
      await sweep("19 POST access-reviews / Ops", exp("RRRRRR"), (w) =>
        http(w, "post", `${X}/access-reviews`, { ...inOps, header: { "Idempotency-Key": uuid() }, body: { id: uuid(), member: meOpsManager, decision: "RETAIN", reason: "P06D" } }),
      );
      const selfReview = await http("approver", "post", `${X}/access-reviews`, {
        ...root,
        header: { "Idempotency-Key": uuid() },
        body: { id: uuid(), member: meRoot.approver, decision: "RETAIN", reason: "P06D self-review" },
      });
      check("19 an Org Admin reviewing themself is refused (403 or 409): another authorised reviewer is required", selfReview.status === 403 || selfReview.status === 409, tag(selfReview));
      const reviews = await sweep("18 GET access-reviews / root", exp("AARRRR"), (w) => http(w, "get", `${X}/access-reviews`, rootQ({ limit: 50 })));
      check("18 the Owner's review is listed (access-reviews list succeeds once a review exists)", ids(reviews.owner).includes(reviewId));
      await sweep("18 GET access-reviews / Ops", exp("RRRRRR"), (w) => http(w, "get", `${X}/access-reviews`, opsQ({ limit: 50 })));
      await sweep("20 GET effective-read-permissions / root", exp("AAAAAR"), (w) => http(w, "get", `${X}/effective-read-permissions`, root));
      const effective = await sweep("20 GET effective-read-permissions / Ops", exp(`RRA${memberInOps ? "A" : "R"}RR`), (w) => http(w, "get", `${X}/effective-read-permissions`, inOps));
      check("20 the answer names the scope and both capabilities", effective.manager.data?.scopeId === OPS && typeof effective.manager.data?.capabilities?.["structure.read"] === "boolean" && typeof effective.manager.data?.capabilities?.["directory.read"] === "boolean");

      // ═══ ADAPTER-LEVEL SECTION (to be filled when the adapters land) ═══
      await adapterSection({ cid, rootScope, ops: OPS, sales: SALES, memberInOps, R, sessions, accounts: accounts! });
    } catch (error) {
      note("journey stopped", `FAIL ${detail(error)}`);
      failures.push(`journey stopped: ${detail(error)}`);
    } finally {
      const text = log
        .map((row) => {
          const kind = row.result.startsWith("FAIL") ? "FAIL" : row.result.startsWith("INFO") ? "INFO" : "PASS";
          return `${kind}  ${row.step}${row.result.length > 4 ? " - " + row.result.replace(/^(PASS|FAIL|INFO)\s?/, "") : ""}`;
        })
        .join("\n");
      const summary = `\nTOTAL ${log.length} steps: ${log.filter((row) => row.result.startsWith("PASS")).length} passed, ${failures.length} failed, ${log.filter((row) => row.result.startsWith("INFO")).length} info\n${failures.map((entry) => "FAILED: " + entry).join("\n")}\n`;
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, text + summary);
      console.log(text + summary);
      for (const who of names) sessions[who]?.end();
    }
    expect(failures).toEqual([]);
  }, 3_600_000);
});

/*
 * ════════════════════════════════════════════════════════════════════════════════════════
 *  ADAPTER-LEVEL SECTION - TO BE FILLED BY THE LEAD ONCE THE ADAPTERS LAND (method names are not final)
 * ════════════════════════════════════════════════════════════════════════════════════════
 * Build each adapter from the same session as the raw calls:  createCompanyStaffPrivacy(session.client, ...) etc.
 * Run it per role (owner, approver, manager, member, member2, outsider) and assert: the call that part 1 proved allowed
 * succeeds and maps to the repository shape; the call part 1 proved refused raises a RepositoryError whose code is
 * forbidden / not-found (never a leak, never an empty success); stale revision -> conflict; retention hold -> its reviewed reason.
 *
 * HOOKS (one per operation; keep the numbering of part 1 in the step names):
 *   api-company-staff-privacy.ts (createCompanyStaffPrivacy)
 *     01 employee file download (assert the PD-04 refusal; success only if a scanner runs)
 *     02 employee file remove (HR grant holder vs everyone else)
 *     05 create staff profile            06 publish / unpublish work contact (self only)
 *     07 erase staff profile (self only) 08 erase employee case (subject only)
 *   api-company-governance.ts (createCompanyGovernance)
 *     03 read policy                     04 publish policy (If-Match, admin only)
 *     17 access inventory                18 list access reviews    19 record access review
 *     20 effective read permissions      21 organization chart     22 department transfer history
 *     23 security audit
 *   api-company-reporting.ts (createCompanyReporting)
 *     09 list exports   10 create export (JSON / CSV blob)   11 export status
 *     12 operations report   13 audit   14 department analytics   15 list KPI observations   16 record KPI observation
 * Context available below: company id, root scope id, Ops / Sales department ids, whether the member holds an Ops seat,
 * the repository per role (R), the signed-in sessions (sessions[who].client) and the account map.
 */
type AdapterContext = {
  cid: string;
  rootScope: string;
  ops: string;
  sales: string;
  memberInOps: boolean;
  R: Record<Who, CompanyRepository>;
  sessions: Record<Who, Awaited<ReturnType<typeof liveSession>>>;
  accounts: Record<string, Account>;
};
async function adapterSection(context: AdapterContext) {
  const { cid, rootScope, ops, sales, memberInOps, R, sessions, accounts: acc } = context;
  const today = sessions.owner.today;
  const ALL = [...names] as Who[];
  const reportQuery = { fromDate: plusDays(today, -30), toDate: plusDays(today, 1), timezone: "UTC" };
  const range = { from: `${reportQuery.fromDate}T00:00:00.000Z`, to: `${reportQuery.toDate}T00:00:00.000Z` };
  const REFUSED = new Set(["forbidden", "not-found"]);
  const mark = (step: string) => `A ${step}`;

  /** Runs `run` as each role: refusals first (a forbidden / not-found RepositoryError, never a success), then the allowed. */
  async function matrix<T>(step: string, allowed: Who[], run: (who: Who) => Promise<T>, write = false) {
    const out = {} as Record<Who, T | undefined>;
    const order = [...ALL].sort((a, b) => Number(allowed.includes(a)) - Number(allowed.includes(b)));
    for (const who of order) {
      if (write) await sleep(4500);
      const label = mark(`${step} / ${who} ${allowed.includes(who) ? "allowed" : "refused"}`);
      try {
        out[who] = await run(who);
        if (allowed.includes(who)) note(label, "PASS");
        else fail(label, "succeeded, expected a refusal");
      } catch (error) {
        if (allowed.includes(who)) {
          if (error instanceof RepositoryError && error.code === "conflict" && error.message === "erasure-held") info(label, "retention hold blocks it (erasure-held)");
          else fail(label, `${detail(error)} (expected success)`);
        } else if (error instanceof RepositoryError && REFUSED.has(error.code)) note(label, `PASS (refused: ${error.code} ${error.message})`);
        else fail(label, `${detail(error)} (expected forbidden or not-found)`);
      }
    }
    return out;
  }
  /** One call that must raise a RepositoryError with this code (and, when given, this message). */
  async function raises(step: string, code: string, run: () => Promise<unknown>, message?: string, write = false) {
    if (write) await sleep(4500);
    try {
      await run();
      fail(mark(step), `succeeded, expected ${code}`);
    } catch (error) {
      check(mark(step), error instanceof RepositoryError && error.code === code && (!message || error.message === message), `${detail(error)} (expected ${code}${message ? ` ${message}` : ""})`);
    }
  }
  async function raw(who: Who, method: "get" | "post" | "put", path: string, init: Record<string, unknown> = {}) {
    await sleep(method === "get" ? 250 : 4500);
    return (sessions[who].client as unknown as { request: (m: string, p: string, i?: Record<string, unknown>) => Promise<{ data: any }> }).request(method, path, init);
  }
  const seatOf = async (who: Who, scopeId: string) => {
    const { data } = await raw(who, "get", "/api/v1/companies/{id}/contexts/{scopeId}/access/me", { path: { id: cid, scopeId } });
    return { accessId: data.accessId as string, generation: data.generation as number };
  };
  const noEmail = (step: string, value: unknown) => {
    const text = JSON.stringify(value).toLowerCase();
    const leaked = names.filter((who) => text.includes(acc[who]!.email.toLowerCase()));
    check(mark(`${step} carries no account e-mail`), leaked.length === 0, leaked.length ? `leaks ${leaked.join(",")}` : "");
  };
  const G = (who: Who) => R[who];
  const S = (who: Who) => R[who];
  const OWNERS: Who[] = ["owner", "approver"];
  const NON_ADMIN: Who[] = ["manager", "member", "member2", "outsider"];
  const seat = {
    owner: await seatOf("owner", rootScope),
    approver: await seatOf("approver", rootScope),
    manager: await seatOf("manager", rootScope),
    member: await seatOf("member", rootScope),
    member2: await seatOf("member2", rootScope),
  };

  // ═══ Governance 21 / 22 / 23 ═══
  const charts = await matrix("21 organizationChart", ["owner", "approver", "manager", "member", "member2"], (w) => G(w).organizationChart!(cid));
  const chartNode = (who: Who, id: string) => charts[who]?.find((node) => node.scopeId === id);
  check(mark("21 manager is seated in Ops and not in Sales"), chartNode("manager", ops)?.seated === true && chartNode("manager", sales)?.seated !== true, `ops=${chartNode("manager", ops)?.seated} sales=${chartNode("manager", sales)?.seated}`);
  check(mark("21 member2 is not seated in Ops"), chartNode("member2", ops)?.seated !== true);
  noEmail("21 chart", charts.owner);
  const transfers = await matrix("22 departmentTransferHistory", OWNERS, (w) => G(w).departmentTransferHistory!(cid));
  check(mark("22 history is a list"), Array.isArray(transfers.owner));
  const audit = await matrix("23 securityAudit", OWNERS, (w) => G(w).securityAudit!(cid));
  check(mark("23 owner sees security events with a page shape"), (audit.owner?.items.length ?? 0) > 0 && "nextCursor" in (audit.owner ?? {}), `${audit.owner?.items.length} rows`);
  noEmail("23 security audit", audit.owner);

  // ═══ Governance 03 / 04 policy ═══
  const policyRoot = await matrix("03 contextPolicy / root", ["owner", "approver", "manager", "member", "member2"], (w) => G(w).contextPolicy!(cid, rootScope));
  check(mark("03 policy names the scope and a version"), policyRoot.owner?.scopeId === rootScope && typeof policyRoot.owner?.version === "number");
  await matrix("03 contextPolicy / Ops", ["owner", "approver", "manager", ...(memberInOps ? (["member"] as Who[]) : [])], (w) => G(w).contextPolicy!(cid, ops));
  for (const who of NON_ADMIN)
    await raises(`04 setContextPolicy / root / ${who} refused`, who === "outsider" ? "not-found" : "forbidden", async () => G(who).setContextPolicy!(cid, rootScope, policyRoot.owner!.version, []), undefined, true);
  await raises("04 setContextPolicy / Ops / manager (own department) refused: admin only", "forbidden", async () => G("manager").setContextPolicy!(cid, ops, (await G("manager").contextPolicy!(cid, ops)).version, []), undefined, true);
  const before = await G("owner").contextPolicy!(cid, rootScope);
  await sleep(4500);
  const published = await G("owner").setContextPolicy!(cid, rootScope, before.version, []).catch((error) => (fail(mark("04 setContextPolicy / owner allowed"), detail(error)), null));
  if (published) {
    note(mark("04 setContextPolicy / owner allowed"), "PASS");
    check(mark("04 publish moves the version forward"), published.version > before.version, `${before.version} -> ${published.version}`);
    await raises("04 stale expected version is a conflict (stale)", "conflict", () => G("owner").setContextPolicy!(cid, rootScope, before.version, []), "stale", true);
    await sleep(4500);
    await G("approver").setContextPolicy!(cid, rootScope, published.version, []).then(
      () => note(mark("04 setContextPolicy / approver allowed"), "PASS"),
      (error) => fail(mark("04 setContextPolicy / approver allowed"), detail(error)),
    );
  }

  // ═══ Governance 17 / 18 / 19 / 20 ═══
  const inventory = await matrix("17 accessInventory / root", OWNERS, (w) => G(w).accessInventory!(cid, rootScope));
  check(mark("17 inventory lists the seats"), (inventory.owner?.members.length ?? 0) >= 5, `${inventory.owner?.members.length} seats`);
  await matrix("17 accessInventory / Ops (Dept Manager refused even in own department)", [], (w) => G(w).accessInventory!(cid, ops));
  await matrix("18 accessReviews / root", OWNERS, (w) => G(w).accessReviews!(cid, rootScope));
  const reviewInput = (reason = "P06D adapter review") => ({ actionId: uuid(), member: seat.member, decision: "RETAIN" as const, reason });
  const created = await matrix("19 createAccessReview / root", OWNERS, (w) => G(w).createAccessReview!(cid, rootScope, reviewInput(`P06D adapter ${w}`)), true);
  for (const who of NON_ADMIN)
    await raises(`19 createAccessReview / root / ${who} refused`, who === "outsider" ? "not-found" : "forbidden", () => G(who).createAccessReview!(cid, rootScope, reviewInput()), undefined, true);
  check(mark("19 the recorded review carries the decision"), created.owner?.decision === "RETAIN");
  await raises("19 an Org Admin cannot review themself (another reviewer is required)", "forbidden", () => G("approver").createAccessReview!(cid, rootScope, { ...reviewInput(), member: seat.approver }), "self-review", true);
  await raises("19 an empty reason is invalid before any request", "invalid", () => G("owner").createAccessReview!(cid, rootScope, reviewInput("  ")), "reason-required");
  const listed = await G("owner").accessReviews!(cid, rootScope).catch((e) => (fail(mark("18 the Owner's review is listed"), detail(e)), null));
  if (listed) check(mark("18 the Owner's review is listed"), listed.items.some((row) => row.id === created.owner?.id));
  const replayInput = reviewInput("P06D replay");
  await sleep(4500);
  const first = await G("owner").createAccessReview!(cid, rootScope, replayInput).catch(() => null);
  await sleep(4500);
  const second = await G("owner").createAccessReview!(cid, rootScope, replayInput).catch(() => null);
  check(mark("19 the same action id replays the same review"), Boolean(first) && first?.id === second?.id, `${first?.id} / ${second?.id}`);
  await matrix("20 effectiveReadPermissions / root", ["owner", "approver", "manager", "member", "member2"], (w) => G(w).effectiveReadPermissions!(cid, rootScope));
  const effectiveOps = await matrix("20 effectiveReadPermissions / Ops", ["manager", ...(memberInOps ? (["member"] as Who[]) : [])], (w) => G(w).effectiveReadPermissions!(cid, ops));
  check(mark("20 the answer names the scope and both capabilities"), effectiveOps.manager?.scopeId === ops && typeof effectiveOps.manager?.structureRead === "boolean" && typeof effectiveOps.manager?.directoryRead === "boolean");

  // ═══ Reporting 12 / 14 / 13 ═══
  const contexts = await Promise.all(ALL.map(async (w) => [w, await R[w].reportingContexts!(cid).catch(() => null)] as const));
  const manages = (w: Who, dept: string | null) => contexts.find(([who]) => who === w)?.[1]?.find((c) => c.departmentId === dept)?.manages === true;
  check(mark("reportingContexts: owner manages root; manager manages Ops, not root; member manages nothing"), manages("owner", null) && manages("manager", ops) && !manages("manager", null) && !manages("member", null));
  const opsRoot = await matrix("12 reportingOperations / root", OWNERS, (w) => R[w].reportingOperations!(cid, null, reportQuery));
  const opsOps = await matrix("12 reportingOperations / Ops", ["manager"], (w) => R[w].reportingOperations!(cid, ops, reportQuery));
  check(mark("12 figures are numbers"), typeof opsRoot.owner?.memberCount === "number" && typeof opsOps.manager?.memberCount === "number");
  noEmail("12 operations", [opsRoot.owner, opsOps.manager]);
  await raises("12 a window over 93 days is invalid", "invalid", () => R.owner.reportingOperations!(cid, null, { ...reportQuery, fromDate: plusDays(today, -200) }));
  const ana = await matrix("14 reportingAnalytics / root", OWNERS, (w) => R[w].reportingAnalytics!(cid, null, range));
  await matrix("14 reportingAnalytics / Ops", ["manager"], (w) => R[w].reportingAnalytics!(cid, ops, range));
  check(mark("14 analytics carries counts only"), ana.owner?.privateContentIncluded === false);
  const aud = await matrix("13 reportingAudit / root", OWNERS, (w) => R[w].reportingAudit!(cid, null));
  await matrix("13 reportingAudit / Ops", ["manager"], (w) => R[w].reportingAudit!(cid, ops));
  check(mark("13 audit rows have an action and a kind"), (aud.owner?.items.length ?? 0) > 0 && aud.owner!.items.every((row) => row.action && row.kind), `${aud.owner?.items.length} rows`);
  noEmail("13 audit", aud.owner);

  // ═══ Reporting 16 / 15 KPI ═══
  const kpi = (over: Record<string, string> = {}) => ({
    actionId: uuid(),
    metric: "P06D adapter scratch",
    source: "synthetic",
    unit: "pct",
    value: "7.5",
    periodStart: `${plusDays(today, -3)}T00:00:00.000Z`,
    periodEnd: `${plusDays(today, -2)}T00:00:00.000Z`,
    ...over,
  });
  const kpiOps = await matrix("16 recordKpiObservation / Ops", ["manager"], (w) => R[w].recordKpiObservation!(cid, ops, kpi()), true);
  const kpiRoot = await matrix("16 recordKpiObservation / root", OWNERS, (w) => R[w].recordKpiObservation!(cid, null, kpi()), true);
  const replay = kpi();
  await sleep(4500);
  const r1 = await R.manager.recordKpiObservation!(cid, ops, replay).catch(() => null);
  await sleep(4500);
  const r2 = await R.manager.recordKpiObservation!(cid, ops, replay).catch(() => null);
  check(mark("16 the same action id does not duplicate"), Boolean(r1) && r1?.id === r2?.id);
  await raises("16 a period ending in the future is refused before any request (period-future)", "invalid", () => R.manager.recordKpiObservation!(cid, ops, kpi({ periodStart: `${plusDays(today, 1)}T00:00:00.000Z`, periodEnd: `${plusDays(today, 5)}T00:00:00.000Z` })), "period-future", true);
  await raises("16 a malformed value is invalid", "invalid", () => R.manager.recordKpiObservation!(cid, ops, kpi({ value: "12,5" })));
  const kOps = await matrix("15 reportingKpiObservations / Ops", ["manager"], (w) => R[w].reportingKpiObservations!(cid, ops, range));
  const kRoot = await matrix("15 reportingKpiObservations / root", OWNERS, (w) => R[w].reportingKpiObservations!(cid, null, range));
  check(mark("15 Ops list holds the Ops observation, not the root one"), Boolean(kpiOps.manager) && kOps.manager!.items.some((row) => row.id === kpiOps.manager!.id) && !kOps.manager!.items.some((row) => row.id === kpiRoot.owner?.id));
  check(mark("15 root list holds the root observation, not the Ops one"), Boolean(kpiRoot.owner) && kRoot.owner!.items.some((row) => row.id === kpiRoot.owner?.id) && !kRoot.owner!.items.some((row) => row.id === kpiOps.manager?.id));

  // ═══ Reporting 10 / 09 / 11 exports ═══
  const exRoot = await matrix("10 requestReportingExport / root", OWNERS, (w) => R[w].requestReportingExport!(cid, null, { dataset: "OPERATIONS", format: "JSON", window: reportQuery }), true);
  const exOps = await matrix("10 requestReportingExport / Ops", ["manager"], (w) => R[w].requestReportingExport!(cid, ops, { dataset: "OPERATIONS", format: "JSON", window: reportQuery }), true);
  check(mark("10 the export is a real file with the server's export id"), Boolean(exRoot.owner?.exportId) && (exRoot.owner?.file.blob.size ?? 0) > 0 && Boolean(exRoot.owner?.file.name.endsWith(".json")), exRoot.owner?.file.name);
  noEmail("10 export", exRoot.owner ? await exRoot.owner.file.blob.text() : "");
  await sleep(4500);
  const csv = await R.owner.requestReportingExport!(cid, null, { dataset: "OPERATIONS", format: "CSV", window: reportQuery }).catch((e) => (fail(mark("10 owner exports CSV"), detail(e)), null));
  if (csv) check(mark("10 CSV export is a .csv file"), csv.file.name.endsWith(".csv") && csv.file.blob.size > 0, csv.file.name);
  await raises("10 manager cannot export AUDIT of root", "forbidden", () => R.manager.requestReportingExport!(cid, null, { dataset: "AUDIT", format: "JSON", window: reportQuery }), undefined, true);
  await sleep(4500);
  await R.manager.requestReportingExport!(cid, ops, { dataset: "AUDIT", format: "JSON", window: reportQuery }).then(() => note(mark("10 manager exports AUDIT of Ops"), "PASS"), (e) => fail(mark("10 manager exports AUDIT of Ops"), detail(e)));
  await raises("10 a window over 93 days is invalid", "invalid", () => R.owner.requestReportingExport!(cid, null, { dataset: "OPERATIONS", format: "JSON", window: { ...reportQuery, fromDate: plusDays(today, -200) } }));
  const hRoot = await matrix("09 reportingExports / root", OWNERS, (w) => R[w].reportingExports!(cid, null));
  const hOps = await matrix("09 reportingExports / Ops", ["manager"], (w) => R[w].reportingExports!(cid, ops));
  const rootExportId = exRoot.owner?.exportId ?? "";
  const opsExportId = exOps.manager?.exportId ?? "";
  check(mark("09 root history holds the root export, not the Ops export"), Boolean(hRoot.owner) && hRoot.owner!.items.some((row) => row.id === rootExportId) && !hRoot.owner!.items.some((row) => row.id === opsExportId));
  check(mark("09 Ops history holds the Ops export, not the root export"), Boolean(hOps.manager) && hOps.manager!.items.some((row) => row.id === opsExportId) && !hOps.manager!.items.some((row) => row.id === rootExportId));
  check(mark("09 nothing is stored: downloadAvailable is false"), [...(hRoot.owner?.items ?? []), ...(hOps.manager?.items ?? [])].every((row) => row.downloadAvailable === false));
  const detailRoot = await matrix("11 reportingExport / root", OWNERS, (w) => R[w].reportingExport!(cid, null, rootExportId));
  await matrix("11 reportingExport / Ops", ["manager"], (w) => R[w].reportingExport!(cid, ops, opsExportId));
  check(mark("11 detail is PUBLISHED without a stored file"), detailRoot.owner?.state === "published" && detailRoot.owner?.downloadAvailable === false);
  await raises("11 an Ops export id under the root scope is not found", "not-found", () => R.owner.reportingExport!(cid, null, opsExportId));
  await raises("11 an unknown export id is not found", "not-found", () => R.owner.reportingExport!(cid, null, uuid()));

  // ═══ Staff privacy 05 / 06 / 07 (subject = member2, a fresh root profile) ═══
  const targetsBefore = await S("owner").staffProfileTargets!(cid, seat.member2.accessId);
  check(mark("05 owner is offered the root for member2's profile"), targetsBefore.some((t) => t.departmentId === null), JSON.stringify(targetsBefore.map((t) => t.contextName)));
  const create = (w: Who, personId: string, departmentId: string | null = null) =>
    S(w).createStaffProfile!(cid, { actionId: uuid(), personId, departmentId, position: `P06D ${w}`, workStatus: "ACTIVE" });
  await matrix("05 createStaffProfile / root (owner for member2, Org Admin for their own seat)", OWNERS, (w) => create(w, w === "owner" ? seat.member2.accessId : seat.approver.accessId), true);
  await raises("05 a second profile for the same seat is a conflict", "conflict", () => create("approver", seat.member2.accessId), "profile-exists", true);
  if (memberInOps) await matrix("05 createStaffProfile / Ops for member (Dept Manager of Ops allowed)", ["manager"], (w) => create(w, seat.member.accessId, ops), true);
  else info(mark("05 createStaffProfile / Ops for a plain member"), "member holds no Ops seat; Ops creation is covered by the raw part");
  const targetsAfter = await S("owner").staffProfileTargets!(cid, seat.member2.accessId);
  check(mark("05 the root is no longer offered after creation"), !targetsAfter.some((t) => t.departmentId === null));
  const own = (await S("member2").ownStaffProfiles!(cid)).find((row) => row.departmentId === null);
  check(mark("05 member2 sees their own new profile (hidden, not erased)"), Boolean(own) && own?.published === false && own?.redacted === false);
  if (own) {
    await matrix("06 setWorkContactPublished (self only)", ["member2"], (w) => S(w).setWorkContactPublished!(cid, own, true), true);
    check(mark("06 the profile now reads as published"), (await S("member2").ownStaffProfiles!(cid)).find((row) => row.profileId === own.profileId)?.published === true);
    await sleep(4500);
    await S("member2").setWorkContactPublished!(cid, own, false).then(() => note(mark("06 member2 unpublishes"), "PASS"), (e) => fail(mark("06 member2 unpublishes"), detail(e)));
    check(mark("06 the profile reads as hidden again"), (await S("member2").ownStaffProfiles!(cid)).find((row) => row.profileId === own.profileId)?.published === false);
    await matrix("07 eraseStaffProfile (self only)", ["member2"], (w) => S(w).eraseStaffProfile!(cid, own), true);
    const afterErase = (await S("member2").ownStaffProfiles!(cid)).find((row) => row.profileId === own.profileId);
    if (afterErase?.redacted) {
      note(mark("07 the profile is redacted"), "PASS");
      await S("member2").eraseStaffProfile!(cid, own).then(() => note(mark("07 erasing again is a no-op"), "PASS"), (e) => fail(mark("07 erasing again is a no-op"), detail(e)));
      await raises("06 work contact on an erased profile is a conflict", "conflict", () => S("member2").setWorkContactPublished!(cid, own, true), "profile-erased", true);
    } else info(mark("07 profile not redacted"), "erasure was held or refused (see the line above)");
  }

  // ═══ 08 eraseEmployeeCase (subject = member) ═══
  const caseId = uuid();
  await raw("owner", "post", "/api/v1/companies/{id}/contexts/{scopeId}/employee-cases", {
    path: { id: cid, scopeId: rootScope },
    header: { "Idempotency-Key": uuid() },
    body: { id: caseId, subject: seat.member, reviewer: seat.approver, reason: "P06D adapter scratch case", evidence: "synthetic" },
  }).then(() => note(mark("08 setup: Owner opens a case about the member"), "PASS"), (e) => fail(mark("08 setup: Owner opens a case about the member"), detail(e)));
  // The subject is refused; the case author (Owner) erases, and erasing again is a no-op.
  await raises("08 eraseEmployeeCase / member (subject) is refused", "forbidden", () => S("member").eraseEmployeeCase!(cid, caseId), "case-erase-forbidden", true);
  await matrix("08 eraseEmployeeCase (author)", ["owner"], (w) => S(w).eraseEmployeeCase!(cid, caseId), true);
  await S("owner").eraseEmployeeCase!(cid, caseId).then(() => note(mark("08 erasing again is a no-op"), "PASS"), (e) => fail(mark("08 erasing again is a no-op"), detail(e)));

  // ═══ 01 download / 02 remove: PD-04, no scanner, no document ═══
  const ghost = { id: uuid(), name: "ghost.pdf" };
  await matrix("01 downloadEmployeeDocument (PD-04: no document, no scanner)", [], (w) => S(w).downloadEmployeeDocument!(cid, seat.member.accessId, ghost));
  info(mark("01 download success path"), "unreachable without MALWARE_SCANNER=clamav and a scanned upload (PD-04); only the honest refusal is asserted");
  await matrix("02 removeEmployeeDocument (no HR grant)", [], (w) => S(w).removeEmployeeDocument!(cid, seat.member.accessId, ghost.id));
  const grantId = uuid();
  const granted = await raw("owner", "post", "/api/v1/companies/{id}/employee-grants", {
    path: { id: cid },
    header: { "Idempotency-Key": uuid() },
    body: { id: grantId, grantee: seat.approver, kind: "HR", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  }).then(() => true, (e) => (fail(mark("02 setup: HR grant to the Org Admin"), detail(e)), false));
  if (granted) {
    await raises("02 HR holder: an unknown document is not found (access passed)", "not-found", () => S("approver").removeEmployeeDocument!(cid, seat.member.accessId, ghost.id), "document-gone", true);
    await raises("01 HR holder: an unknown document cannot be downloaded", "not-found", () => S("approver").downloadEmployeeDocument!(cid, seat.member.accessId, ghost));
    await raw("owner", "post", "/api/v1/companies/{id}/employee-grants/{grantId}/revoke", { path: { id: cid, grantId }, body: {} }).then(() => note(mark("02 cleanup: grant revoked"), "PASS"), (e) => fail(mark("02 cleanup: grant revoked"), detail(e)));
    await raises("02 after revoke the former HR holder is refused", "forbidden", () => S("approver").removeEmployeeDocument!(cid, seat.member.accessId, ghost.id), undefined, true);
  }
}

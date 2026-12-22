import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { typedAs } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { revisionTag } from "./api-shared";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated P06-C FINAL verification (published Markdown discovery, cross-department isolation, resource final items and the
 * reviewed reasons) against the LOCAL isolated Backend with synthetic accounts and the real Client adapters. Every business
 * prerequisite goes through the repository methods; raw HTTP (session.client.request) only reads an exact status.
 * API_LIVE_P06C_ACCOUNTS = JSON { owner, approver, manager, member, member2, outsider } of { email, password }.
 * LIVE_REPORT=<file> keeps the step log. Never run against production; never run automatically.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P06C_ACCOUNTS;
const accounts = accountsPath
  ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>)
  : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const detail = (error: unknown) =>
  error instanceof ApiHttpError
    ? `HTTP ${error.status} ${error.code ?? ""}`
    : error instanceof RepositoryError
      ? `${error.code}: ${error.message}`
      : String(error);
const note = (step: string, result: string) => log.push({ step, result });
const fail = (step: string, why: string) => {
  note(step, `FAIL ${why}`);
  failures.push(`${step}: ${why}`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (
        !(error instanceof ApiHttpError && error.status === 429) ||
        attempt >= 4
      )
        throw error;
      await sleep(20_000);
    }
  }
}
async function must<T>(
  step: string,
  run: () => Promise<T>,
  info?: (value: T) => string,
): Promise<T> {
  try {
    const value = await run();
    note(step, `PASS${info ? ` ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    fail(step, detail(error));
    throw error;
  }
}
async function refused(step: string, run: () => Promise<unknown>) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    note(step, `PASS (refused: ${detail(error)})`);
  }
}
/** The adapter's RepositoryError message must equal the reviewed key (and its code, when given). */
async function reasoned(
  step: string,
  run: () => Promise<unknown>,
  key: string,
  code?: RepositoryError["code"],
) {
  try {
    await run();
    fail(step, `allowed (expected '${key}')`);
  } catch (error) {
    if (
      error instanceof RepositoryError &&
      error.message === key &&
      (!code || error.code === code)
    )
      note(step, `PASS (${error.code}: ${key})`);
    else fail(step, `got ${detail(error)}, expected ${code ?? "*"}: ${key}`);
  }
}
/** A hidden read is refused, null or empty; anything else is a leak. */
async function hidden(step: string, run: () => Promise<unknown>) {
  try {
    const value = await run();
    if (
      value === null ||
      value === undefined ||
      (Array.isArray(value) && value.length === 0)
    )
      note(step, `PASS (hidden: ${value === null ? "null" : "empty"})`);
    else fail(step, `visible: ${JSON.stringify(value).slice(0, 100)}`);
  } catch (error) {
    note(step, `PASS (hidden: refused ${detail(error)})`);
  }
}
const check = (step: string, ok: boolean, info = "") =>
  ok
    ? note(step, `PASS${info ? ` ${info}` : ""}`)
    : fail(step, info || "check failed");
const at = (day: string, time: string) =>
  new Date(`${day}T${time}:00.000Z`).toISOString();
const plusDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

describe.skipIf(!liveConfigured || !accounts)(
  "P06-C final verification (live, isolated Backend)",
  () => {
    it("knowledge discovery + resource final items", async () => {
      const names = [
        "owner",
        "approver",
        "manager",
        "member",
        "member2",
        "outsider",
      ] as const;
      type Who = (typeof names)[number];
      const sessions = {} as Record<
        Who,
        Awaited<ReturnType<typeof liveSession>>
      >;
      for (const who of names) {
        for (let attempt = 0; ; attempt++) {
          try {
            sessions[who] = await liveSession(accounts![who]!);
            break;
          } catch (error) {
            if (
              !(error instanceof ApiHttpError) ||
              error.status !== 429 ||
              attempt >= 8
            )
              throw error;
            await sleep(6000);
          }
        }
      }
      const throttled = (repo: CompanyRepository) =>
        new Proxy(repo, {
          get: (target, name) => {
            const member = (
              target as unknown as Record<string | symbol, unknown>
            )[name];
            if (typeof member !== "function") return member;
            const write =
              /^(save|create|submit|decide|set|remove|invite|accept|update|add|publish|acknowledge|remind|upload|complete|withdraw|retire|allocate|cancel|return|issue|schedule|change|archive|rename)/.test(
                String(name),
              );
            return async (...args: unknown[]) => {
              await sleep(write ? 4500 : 250);
              const call = () =>
                (member as (...inner: unknown[]) => Promise<unknown>).apply(
                  target,
                  args,
                );
              return write ? call() : patiently(call);
            };
          },
        });
      const R = Object.fromEntries(
        Object.entries(sessions).map(([key, value]) => [
          key,
          throttled(createApiCompanyRepository(value.client)),
        ]),
      ) as Record<Who, CompanyRepository>;
      const suffix = Date.now().toString(36).slice(-5);
      const key = () => crypto.randomUUID();
      const today = sessions.owner.today;
      const day1 = plusDays(today, 3);
      const day2 = plusDays(today, 4);
      let cid = "";
      try {
        // ── Setup through the Client's own flows ──
        const company = await must(
          "setup owner creates the Company (Ops, Sales)",
          () =>
            R.owner.create({
              name: `P06C ${suffix}`,
              legalName: `P06C ${suffix} LLC`,
              currency: "toman",
              fiscalStartMonth: 1,
              departments: ["Ops", "Sales"],
            }),
        );
        cid = company.id;
        const join = async (
          who: Who,
          role: "admin" | "member" | "manager",
          departmentId = "",
        ) => {
          const before = new Set(
            (await R[who].invitations()).map((entry) => entry.id),
          );
          await R.owner.invite(cid, {
            email: accounts![who]!.email,
            role,
            departmentId,
            position: "",
            supervisorId: null,
          });
          const offer = (await R[who].invitations()).find(
            (entry) => !before.has(entry.id),
          );
          if (!offer) throw new Error(`${who}: no invitation`);
          await R[who].acceptInvitation(offer.id);
          await sleep(1200);
        };
        const departments = await R.owner.departments(cid);
        const ops = departments.find((entry) => entry.name === "Ops")!;
        const sales = departments.find((entry) => entry.name === "Sales")!;
        await must("setup approver joins as Org Admin", () =>
          join("approver", "admin"),
        );
        await must("setup member joins", () => join("member", "member"));
        await must("setup member2 joins", () => join("member2", "member"));
        await must("setup member2 is Dept Manager of Sales", () =>
          join("member2", "manager", sales.id),
        );
        await must("setup manager joins as member", () =>
          join("manager", "member"),
        );
        await must("setup manager is Dept Manager of Ops", () =>
          join("manager", "manager", ops.id),
        );
        let memberInOps = false;
        try {
          await join("member", "member", ops.id);
          memberInOps = true;
          note("setup member also takes a plain seat in Ops", "PASS");
        } catch (error) {
          note(
            "setup member also takes a plain seat in Ops",
            `INFO refused: ${detail(error)}`,
          );
        }

        // ═══ A. Published Markdown discovery and read permissions (root context) ═══
        const folder = await must("A1 owner creates a root folder", () =>
          R.owner.createKnowledgeFolder!(cid, null, {
            actionId: key(),
            parentId: null,
            title: `Final ${suffix}`,
          }),
        );
        const title = `Policy ${suffix}`;
        const doc = await must(
          "A1 owner creates a DRAFT page (not published)",
          () =>
            R.owner.createKnowledgeDocument!(cid, null, {
              actionId: key(),
              folderId: folder.id,
              title,
              description: "Final",
              body: "# Policy\n\nFIRST-BODY",
              publish: null,
            }),
        );
        check("A1 the page is a draft", doc.page === "draft");
        const seesFolder = async (who: Who) =>
          (await R[who].knowledgeFolders!(cid, null)).some(
            (row) => row.id === folder.id,
          );
        const seesDoc = async (who: Who) =>
          (await R[who].knowledgeDocuments!(cid, null)).some(
            (row) => row.id === doc.documentId,
          );
        const seesSearch = async (who: Who) =>
          (await R[who].knowledgeDocuments!(cid, null, { search: title })).some(
            (row) => row.id === doc.documentId,
          );
        check(
          "A1 member does not see the folder (tree)",
          !(await seesFolder("member")),
        );
        check(
          "A1 member does not see the document (list)",
          !(await seesDoc("member")),
        );
        check(
          "A1 member does not find the document (search by title)",
          !(await seesSearch("member")),
        );
        check(
          "A1 member has no detail for the draft",
          (await R.member.knowledgeDocument!(cid, null, doc.documentId)) ===
            null,
        );
        check(
          "A1 member reads no page of the draft",
          (await R.member.knowledgePage!(cid, null, doc.documentId)) === null,
        );
        check("A1 owner does see the draft", await seesDoc("owner"));

        await must("A2 owner publishes v1 with acknowledgement required", () =>
          R.owner.publishKnowledgePage!(cid, null, doc.documentId, 1, true),
        );
        check("A2 member sees the folder", await seesFolder("member"));
        check(
          "A2 member sees the document in the list",
          await seesDoc("member"),
        );
        check("A2 member finds it by title", await seesSearch("member"));
        check(
          "A2 member reads the document detail",
          (await R.member.knowledgeDocument!(cid, null, doc.documentId))
            ?.title === title,
        );
        const published = await must("A2 member reads the published page", () =>
          R.member.knowledgePage!(cid, null, doc.documentId),
        );
        check(
          "A2 published body v1 served and not yet acknowledged",
          published?.publishedNumber === 1 &&
            published.number === 1 &&
            !!published.body?.includes("FIRST-BODY") &&
            published.acknowledged === false,
        );
        const acked = await must("A2 member acknowledges", () =>
          R.member.acknowledgeKnowledgePage!(cid, null, doc.documentId),
        );
        check("A2 acknowledged flag served", acked.acknowledged === true);
        const report = await must(
          "A2 owner reads the acknowledgement report",
          () => R.owner.knowledgeAcknowledgements!(cid, null, doc.documentId),
          (row) => (row ? `${row.acknowledged}/${row.audience}` : "null"),
        );
        check(
          "A2 acknowledged count is 1 of the audience",
          report?.acknowledged === 1 && report.audience >= 1,
          report ? `${report.acknowledged}/${report.audience}` : "null",
        );

        const draft = await must("A3 owner saves v2 as a new draft", () =>
          R.owner.saveKnowledgePageDraft!(
            cid,
            null,
            doc.documentId,
            "# Policy\n\nSECOND-DRAFT-TEXT",
            "second",
          ),
        );
        check(
          "A3 the draft is ahead of the published number",
          draft.number === 2 && draft.publishedNumber === 1,
        );
        const still = await R.member.knowledgePage!(cid, null, doc.documentId);
        check(
          "A3 member still reads published v1 only (never the draft text)",
          still?.number === 1 &&
            still.publishedNumber === 1 &&
            !!still.body?.includes("FIRST-BODY") &&
            !still.body.includes("SECOND-DRAFT") &&
            still.versions.length === 1,
        );
        check(
          "A3 the draft number itself is not readable by the member",
          !(
            await R.member.knowledgePage!(cid, null, doc.documentId, 2).catch(
              () => null,
            )
          )?.body?.includes("SECOND-DRAFT"),
        );

        await must("A4 owner archives the document", () =>
          R.owner.updateKnowledgeDocument!(cid, null, doc.documentId, {
            archived: true,
          }),
        );
        check(
          "A4 member no longer sees it in the list",
          !(await seesDoc("member")),
        );
        check(
          "A4 member no longer finds it by title",
          !(await seesSearch("member")),
        );
        await hidden("A4 member reads no page of the archived document", () =>
          R.member.knowledgePage!(cid, null, doc.documentId),
        );
        await must("A4 owner restores the document", () =>
          R.owner.updateKnowledgeDocument!(cid, null, doc.documentId, {
            archived: false,
          }),
        );
        check("A4 member sees it again", await seesDoc("member"));

        const folderRow = (await R.owner.knowledgeFolders!(cid, null)).find(
          (row) => row.id === folder.id,
        )!;
        await must("A5 owner archives the folder", () =>
          R.owner.updateKnowledgeFolder!(cid, null, folderRow, {
            archived: true,
          }),
        );
        check(
          "A5 member no longer sees the folder",
          !(await seesFolder("member")),
        );
        check(
          "A5 member no longer sees the document in the archived folder",
          !(await seesDoc("member")),
        );
        const archivedFolder = (
          await R.owner.knowledgeFolders!(cid, null)
        ).find((row) => row.id === folder.id)!;
        await must("A5 owner restores the folder", () =>
          R.owner.updateKnowledgeFolder!(cid, null, archivedFolder, {
            archived: false,
          }),
        );
        check(
          "A5 member sees folder and document again",
          (await seesFolder("member")) && (await seesDoc("member")),
        );

        // Outsider: every read refused or empty; the exact HTTP status once.
        await hidden("A6 outsider contexts", () =>
          R.outsider.knowledgeContexts!(cid),
        );
        await hidden("A6 outsider folders", () =>
          R.outsider.knowledgeFolders!(cid, null),
        );
        await hidden("A6 outsider documents", () =>
          R.outsider.knowledgeDocuments!(cid, null),
        );
        await hidden("A6 outsider search", () =>
          R.outsider.knowledgeDocuments!(cid, null, { search: title }),
        );
        await hidden("A6 outsider document detail", () =>
          R.outsider.knowledgeDocument!(cid, null, doc.documentId),
        );
        await hidden("A6 outsider page", () =>
          R.outsider.knowledgePage!(cid, null, doc.documentId),
        );
        const rootScope = (
          await typedAs<paths>(sessions.owner.client).request(
            "get",
            "/api/v1/companies/{id}",
            { path: { id: cid } },
          )
        ).data.scopeId;
        const raw = typedAs<paths>(sessions.outsider.client);
        try {
          await raw.request(
            "get",
            "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/folders",
            { path: { id: cid, scopeId: rootScope }, query: { limit: 10 } },
          );
          fail("A6 outsider raw folders GET", "HTTP 200 (expected a refusal)");
        } catch (error) {
          check(
            "A6 outsider raw folders GET status",
            error instanceof ApiHttpError &&
              (error.status === 403 || error.status === 404),
            `HTTP ${error instanceof ApiHttpError ? error.status : "?"}`,
          );
          note("A6 outsider raw status (exact)", `INFO ${detail(error)}`);
        }

        // Cross-department: Ops and Sales.
        note(
          "A7 member2 (no Ops seat) contexts",
          `INFO ${(await R.member2.knowledgeContexts!(cid).catch((error: unknown) => [{ name: `refused ${detail(error)}` }])).map((row) => row.name).join(", ")}`,
        );
        note(
          "A7 manager (Ops) contexts",
          `INFO ${(await R.manager.knowledgeContexts!(cid)).map((row) => row.name).join(", ")}`,
        );
        const opsFolder = await must(
          "A7 Ops manager creates an Ops knowledge folder",
          () =>
            R.manager.createKnowledgeFolder!(cid, ops.id, {
              actionId: key(),
              parentId: null,
              title: "Ops pages",
            }),
        );
        const opsTitle = `Ops runbook ${suffix}`;
        const opsDoc = await must(
          "A7 Ops manager creates and publishes an Ops page",
          () =>
            R.manager.createKnowledgeDocument!(cid, ops.id, {
              actionId: key(),
              folderId: opsFolder.id,
              title: opsTitle,
              description: null,
              body: "# Ops\n\nOPS-PUBLISHED",
              publish: { ackRequired: false },
            }),
        );
        check("A7 the Ops page is published", opsDoc.page === "published");
        const opsDraft = await must(
          "A7 Ops manager creates a draft-only Ops page",
          () =>
            R.manager.createKnowledgeDocument!(cid, ops.id, {
              actionId: key(),
              folderId: opsFolder.id,
              title: `Ops draft ${suffix}`,
              description: null,
              body: "OPS-DRAFT-TEXT",
              publish: null,
            }),
        );
        await hidden("A7 member2 (no Ops seat) Ops folders", () =>
          R.member2.knowledgeFolders!(cid, ops.id),
        );
        await hidden("A7 member2 Ops documents", () =>
          R.member2.knowledgeDocuments!(cid, ops.id),
        );
        await hidden("A7 member2 Ops published page", () =>
          R.member2.knowledgePage!(cid, ops.id, opsDoc.documentId),
        );
        check(
          "A7 the Ops page is not visible via the root context (member)",
          !(await R.member.knowledgeDocuments!(cid, null)).some(
            (row) => row.id === opsDoc.documentId,
          ),
        );
        check(
          "A7 not found via root search either",
          !(
            await R.member.knowledgeDocuments!(cid, null, { search: opsTitle })
          ).some((row) => row.id === opsDoc.documentId),
        );
        await hidden(
          "A7 member reads the Ops page through the root context",
          () => R.member.knowledgePage!(cid, null, opsDoc.documentId),
        );
        if (memberInOps) {
          check(
            "A7 plain Ops member sees the published Ops page",
            (await R.member.knowledgeDocuments!(cid, ops.id)).some(
              (row) => row.id === opsDoc.documentId,
            ),
          );
          check(
            "A7 plain Ops member reads its published body",
            !!(
              await R.member.knowledgePage!(cid, ops.id, opsDoc.documentId)
            )?.body?.includes("OPS-PUBLISHED"),
          );
          check(
            "A7 the Ops draft is not in the Ops member's list",
            !(await R.member.knowledgeDocuments!(cid, ops.id)).some(
              (row) => row.id === opsDraft.documentId,
            ),
          );
          await hidden(
            "A7 the Ops draft page is not readable by the Ops member",
            () => R.member.knowledgePage!(cid, ops.id, opsDraft.documentId),
          );
        } else {
          note(
            "A7 plain Ops member checks",
            "INFO skipped: the Backend did not seat the member in Ops",
          );
          await hidden("A7 root member cannot read the Ops draft", () =>
            R.member.knowledgePage!(cid, ops.id, opsDraft.documentId),
          );
        }
        const salesFolder = await must(
          "A8 Sales manager creates a Sales folder",
          () =>
            R.member2.createKnowledgeFolder!(cid, sales.id, {
              actionId: key(),
              parentId: null,
              title: "Sales pages",
            }),
        );
        const salesDoc = await must(
          "A8 Sales manager creates a published Sales page",
          () =>
            R.member2.createKnowledgeDocument!(cid, sales.id, {
              actionId: key(),
              folderId: salesFolder.id,
              title: `Sales playbook ${suffix}`,
              description: null,
              body: "SALES-PUBLISHED",
              publish: { ackRequired: false },
            }),
        );
        await hidden(
          "A8 Owner (no Sales seat: the Backend requires a seat per context) Sales folders",
          () => R.owner.knowledgeFolders!(cid, sales.id),
        );
        await hidden("A8 Ops manager (no Sales seat) Sales folders", () =>
          R.manager.knowledgeFolders!(cid, sales.id),
        );
        await hidden("A8 Ops manager Sales documents", () =>
          R.manager.knowledgeDocuments!(cid, sales.id),
        );
        await hidden("A8 Ops manager Sales page", () =>
          R.manager.knowledgePage!(cid, sales.id, salesDoc.documentId),
        );
        await refused("A8 Ops manager cannot create in Sales", () =>
          R.manager.createKnowledgeFolder!(cid, sales.id, {
            actionId: key(),
            parentId: null,
            title: "Nope",
          }),
        );
        await hidden(
          "A8 Ops manager cannot see the Sales page through Ops",
          () => R.manager.knowledgePage!(cid, ops.id, salesDoc.documentId),
        );

        // ═══ B. Resource final items ═══
        // B1 workflow archival: a request for an archived-workflow type is refused.
        const type1 = await must("B1 owner creates a type", () =>
          R.owner.createResourceType(cid, null, "Archive me"),
        );
        const res1 = await must("B1 owner adds a resource of that type", () =>
          R.owner.addResource(cid, {
            name: `Arch ${suffix}`,
            tag: `AR-${suffix}`,
            typeId: type1.id,
            departmentId: null,
          }),
        );
        const wf1 = await must("B1 owner creates a 1-step workflow", () =>
          R.owner.createResourceWorkflow!(cid, null, {
            actionId: key(),
            typeId: type1.id,
            steps: [{ roles: ["ORG_ADMIN"] }],
          }),
        );
        await must(
          "B1 owner publishes it",
          () => R.owner.publishResourceWorkflow!(cid, null, wf1.id),
          (row) => row.state,
        );
        const archivedWf = await must(
          "B1 owner archives it (archiveResourceWorkflow)",
          () => R.owner.archiveResourceWorkflow!(cid, null, wf1.id),
          (row) => row.state,
        );
        check(
          "B1 the workflow reads archived",
          archivedWf.state === "archived",
        );
        await reasoned(
          "B1 a request for the type is refused",
          () =>
            R.member.submitResourceRequest!(cid, null, res1.id, {
              actionId: key(),
              startAt: at(day1, "09:00"),
              endAt: at(day1, "10:00"),
              reason: "x",
            }),
          "workflow-required",
          "conflict",
        );

        // Type 2: a published [OWNER] workflow for the reviewed-reason and approval cases.
        const type2 = await must("B2 owner creates the working type", () =>
          R.owner.createResourceType(cid, null, "Gear"),
        );
        const wf2 = await must(
          "B2 owner creates its workflow (Owner step)",
          () =>
            R.owner.createResourceWorkflow!(cid, null, {
              actionId: key(),
              typeId: type2.id,
              steps: [{ roles: ["OWNER"] }],
            }),
        );
        await must("B2 owner publishes it", () =>
          R.owner.publishResourceWorkflow!(cid, null, wf2.id),
        );
        await reasoned(
          "B2 editing the published workflow is refused",
          () =>
            R.owner.saveResourceWorkflow!(cid, null, wf2.id, [
              { roles: ["ORG_ADMIN"] },
            ]),
          "workflow-immutable",
          "conflict",
        );
        const gear = await must("B2 owner adds Gear (tagged)", () =>
          R.owner.addResource(cid, {
            name: `Gear ${suffix}`,
            tag: `GE-${suffix}`,
            typeId: type2.id,
            departmentId: null,
          }),
        );
        await reasoned(
          "B2 a duplicate asset tag",
          () =>
            R.owner.addResource(cid, {
              name: "Dup",
              tag: `GE-${suffix}`,
              typeId: type2.id,
              departmentId: null,
            }),
          "Asset tag already used in this company" /* the add-resource adapter words it; the screen maps it to tag-taken; the raw reason ASSET_TAG_CONFLICT was confirmed by a direct HTTP check */,
          "conflict",
        );

        const winA = { startAt: at(day1, "09:00"), endAt: at(day1, "10:00") };
        const qa = await must("B3 member requests Gear (request A)", () =>
          R.member.submitResourceRequest!(cid, null, gear.id, {
            actionId: key(),
            ...winA,
            reason: "A",
          }),
        );
        const people = await R.owner.scopeMembers!(cid, null);
        const me = people.find(
          (entry) => entry.accessId === qa.requesterAccessId,
        )!;
        const who = { accessId: me.accessId, generation: me.generation };
        await reasoned(
          "B3 an Org Admin decides a step that lists only Owner",
          () => R.approver.decide(cid, qa.id, "approved", null),
          "role-required",
          "forbidden",
        );
        const booking = await must(
          "B3 owner books Gear directly over A's window (after submission)",
          () =>
            R.owner.allocateResource!(cid, null, gear.id, {
              actionId: key(),
              member: who,
              startAt: at(day1, "09:30"),
              endAt: at(day1, "10:30"),
            }),
        );
        await reasoned(
          "B3 an overlapping direct booking",
          () =>
            R.owner.allocateResource!(cid, null, gear.id, {
              actionId: key(),
              member: who,
              startAt: at(day1, "10:00"),
              endAt: at(day1, "10:15"),
            }),
          "unavailable",
          "conflict",
        );
        await reasoned(
          "B3 an overlapping request",
          () =>
            R.member.submitResourceRequest!(cid, null, gear.id, {
              actionId: key(),
              startAt: at(day1, "09:45"),
              endAt: at(day1, "10:00"),
              reason: "B",
            }),
          "unavailable",
          "conflict",
        );
        await reasoned(
          "B3 final approval of A over the new booking",
          () => R.owner.decide(cid, qa.id, "approved", null),
          "unavailable",
          "conflict",
        );
        await must("B3 owner cancels the direct booking", () =>
          R.owner.cancelAllocation!(cid, null, booking.id),
        );
        await must("B3 owner rejects A with a reason (clean-up)", () =>
          R.owner.decide(cid, qa.id, "rejected", "cleanup"),
        );

        // Booking return: a booking that has already started.
        const gadget = await must(
          "B4 owner adds equipment for return/custody/maintenance",
          () =>
            R.owner.addResource(cid, {
              name: `Gadget ${suffix}`,
              tag: `GA-${suffix}`,
              typeId: type2.id,
              departmentId: null,
            }),
        );
        let started: { id: string } | null = null;
        try {
          started = await R.owner.allocateResource!(cid, null, gadget.id, {
            actionId: key(),
            member: who,
            startAt: new Date(Date.now() - 5 * 60_000).toISOString(),
            endAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          });
          note(
            "B4 direct allocation with startAt 5 minutes in the past",
            "INFO allowed (a started booking exists)",
          );
        } catch (error) {
          note(
            "B4 direct allocation with startAt 5 minutes in the past",
            `INFO refused: ${detail(error)}`,
          );
          try {
            started = await R.owner.allocateResource!(cid, null, gadget.id, {
              actionId: key(),
              member: who,
              startAt: new Date(Date.now() + 15_000).toISOString(),
              endAt: new Date(Date.now() + 60 * 60_000).toISOString(),
            });
            note(
              "B4 fallback: booking starting in ~15 s",
              "INFO allowed; waiting for it to start",
            );
            await sleep(20_000);
          } catch (second) {
            note(
              "B4 fallback: booking starting in ~15 s",
              `INFO refused: ${detail(second)}`,
            );
          }
        }
        if (started) {
          await must("B4 returnAllocation on the started booking", () =>
            R.owner.returnAllocation!(cid, null, started!.id),
          );
          const back = (
            await R.owner.resourceAllocations!(cid, null, gadget.id)
          ).find((row) => row.id === started!.id);
          check(
            "B4 the allocation reads returned",
            back?.state === "returned",
            back
              ? `${back.state} endedAt=${back.endedAt ?? "null"}`
              : "missing",
          );
          await refused(
            "B4 a returned allocation cannot be returned again",
            () => R.owner.returnAllocation!(cid, null, started!.id),
          );
        } else
          note(
            "B4 returnAllocation",
            "INFO skipped: the Backend allowed no started booking",
          );

        // Custody list.
        await reasoned(
          "B5 a past expected-return date",
          () =>
            R.owner.issueCustody!(cid, null, gadget.id, {
              actionId: key(),
              member: who,
              expectedReturnAt: new Date(Date.now() - 3_600_000).toISOString(),
            }),
          "return-date",
          "invalid",
        );
        const custody = await must("B5 owner hands the gadget over", () =>
          R.owner.issueCustody!(cid, null, gadget.id, {
            actionId: key(),
            member: who,
            expectedReturnAt: null,
          }),
        );
        const held = (
          await R.owner.resourceCustody!(cid, null, gadget.id)
        ).find((row) => row.id === custody.id);
        check(
          "B5 the custody list shows the holder and no return yet",
          !!held && held.memberName === me.name && held.returnedAt === null,
          held ? `${held.memberName} returnedAt=${held.returnedAt}` : "missing",
        );
        await must("B5 owner marks it returned", () =>
          R.owner.returnCustody!(cid, null, gadget.id, custody.id),
        );
        const gone = (
          await R.owner.resourceCustody!(cid, null, gadget.id)
        ).find((row) => row.id === custody.id);
        check(
          "B5 the custody list shows returnedAt",
          !!gone?.returnedAt,
          gone?.returnedAt ?? "missing",
        );

        // Maintenance list.
        const job = await must("B6 owner schedules maintenance", () =>
          R.owner.scheduleMaintenance!(cid, null, gadget.id, {
            actionId: key(),
            kind: "Service",
            reason: null,
            scheduledAt: at(day2, "09:00"),
            responsible: who,
          }),
        );
        const scheduled = (
          await R.owner.resourceMaintenance!(cid, null, gadget.id)
        ).find((row) => row.id === job.id);
        check(
          "B6 the maintenance list shows it scheduled",
          scheduled?.state === "scheduled" && scheduled.kind === "Service",
          scheduled?.state ?? "missing",
        );
        await must("B6 maintenance starts", () =>
          R.owner.changeMaintenanceState!(
            cid,
            null,
            gadget.id,
            job.id,
            "in-progress",
          ),
        );
        check(
          "B6 the list shows in-progress",
          (await R.owner.resourceMaintenance!(cid, null, gadget.id)).find(
            (row) => row.id === job.id,
          )?.state === "in-progress",
        );
        await must("B6 maintenance completes", () =>
          R.owner.changeMaintenanceState!(
            cid,
            null,
            gadget.id,
            job.id,
            "completed",
          ),
        );
        const done = (
          await R.owner.resourceMaintenance!(cid, null, gadget.id)
        ).find((row) => row.id === job.id);
        check(
          "B6 the list shows completed with completedAt",
          done?.state === "completed" && !!done.completedAt,
          done?.state ?? "missing",
        );

        // PHYSICAL_ASSET_REQUIRED: custody / maintenance on a room (Backend: room profile or non-active resource).
        const hall = await must("B7 owner adds a room", () =>
          R.owner.addResource(cid, {
            name: `Hall ${suffix}`,
            tag: `HA-${suffix}`,
            typeId: type2.id,
            departmentId: null,
          }),
        );
        await must("B7 owner makes it a room", () =>
          R.owner.setRoomProfile!(cid, null, hall.id, { seats: 8, floor: "1" }),
        );
        await reasoned(
          "B7 custody on a room",
          () =>
            R.owner.issueCustody!(cid, null, hall.id, {
              actionId: key(),
              member: who,
              expectedReturnAt: null,
            }),
          "physical-asset-required",
          "conflict",
        );
        await reasoned(
          "B7 maintenance on a room",
          () =>
            R.owner.scheduleMaintenance!(cid, null, hall.id, {
              actionId: key(),
              kind: "Clean",
              reason: null,
              scheduledAt: at(day2, "09:00"),
              responsible: who,
            }),
          "physical-asset-required",
          "conflict",
        );

        // STALE_REVISION stays unpublished: a stale If-Match is a bare 409 without a public reason.
        const staleFolder = (await R.owner.knowledgeFolders!(cid, null)).find(
          (row) => row.id === folder.id,
        )!;
        try {
          await typedAs<paths>(sessions.owner.client).request(
            "patch",
            "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/folders/{target}",
            {
              path: { id: cid, scopeId: rootScope, target: folder.id },
              header: {
                "If-Match": revisionTag(Math.max(0, staleFolder.revision - 1)),
              },
              body: { title: `Stale ${suffix}` },
            },
          );
          fail("B8 stale If-Match write", "allowed (expected 409)");
        } catch (error) {
          const bare =
            error instanceof ApiHttpError &&
            error.status === 409 &&
            !error.details.some((entry) => entry.code === "STALE_REVISION") &&
            error.code !== ("STALE_REVISION" as never);
          check(
            "B8 stale If-Match write is a bare 409 (no public reason)",
            bare,
            detail(error) +
              (error instanceof ApiHttpError
                ? ` details=${error.details.map((entry) => entry.code).join(",") || "none"}`
                : ""),
          );
        }
      } catch (error) {
        note("journey stopped", `FAIL ${detail(error)}`);
      } finally {
        const text = log
          .map(
            (row) =>
              `${row.result.startsWith("FAIL") ? "FAIL" : row.result.startsWith("INFO") ? "INFO" : "PASS"}  ${row.step}${row.result.length > 4 ? " - " + row.result.replace(/^(PASS|FAIL|INFO)\s?/, "") : ""}`,
          )
          .join("\n");
        const summary = `\nTOTAL ${log.length} steps: ${log.filter((row) => row.result.startsWith("PASS")).length} passed, ${failures.length} failed, ${log.filter((row) => row.result.startsWith("INFO")).length} info\n${failures.map((entry) => "FAILED: " + entry).join("\n")}\n`;
        if (process.env.LIVE_REPORT)
          writeFileSync(process.env.LIVE_REPORT, text + summary);
        console.log(text + summary);
        for (const who of names) sessions[who]?.end();
      }
      expect(failures).toEqual([]);
    }, 3_600_000);
  },
);

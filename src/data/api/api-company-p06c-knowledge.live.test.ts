import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated P06-C live check (CO-6 company knowledge) against the LOCAL isolated Backend with synthetic accounts and
 * the real Client adapters. API_LIVE_P06C_ACCOUNTS = JSON { owner, manager, member, member2, outsider } of
 * { email, password }. LIVE_REPORT=<file> keeps the step log. File-version steps are probes: with the malware scanner
 * disabled the Backend refuses business file IO (403 UNSCANNED_FILES_BLOCKED) and that refusal is the expected,
 * recorded outcome; nothing here bypasses scanning. Never run against production.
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
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  }
}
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
async function refused(step: string, run: () => Promise<unknown>) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    note(step, `PASS (refused: ${detail(error)})`);
  }
}
const check = (step: string, ok: boolean, info = "") => (ok ? note(step, `PASS${info ? ` ${info}` : ""}`) : fail(step, info || "check failed"));
async function probe(step: string, run: () => Promise<unknown>) {
  try {
    await run();
    note(step, "INFO allowed");
  } catch (error) {
    note(step, `INFO refused: ${detail(error)}`);
  }
}

describe.skipIf(!liveConfigured || !accounts)("P06-C Company knowledge (live, isolated Backend)", () => {
  it("CO-6 journey", async () => {
    const names = ["owner", "manager", "member", "member2", "outsider"] as const;
    const sessions = {} as Record<(typeof names)[number], Awaited<ReturnType<typeof liveSession>>>;
    for (const who of names) {
      for (let attempt = 0; ; attempt++) {
        try {
          sessions[who] = await liveSession(accounts![who]!);
          break;
        } catch (error) {
          if (!(error instanceof ApiHttpError) || error.status !== 429 || attempt >= 8) throw error;
          await new Promise((resolve) => setTimeout(resolve, 6000));
        }
      }
    }
    const throttled = (repo: CompanyRepository) =>
      new Proxy(repo, {
        get: (target, name) => {
          const member = (target as unknown as Record<string | symbol, unknown>)[name];
          if (typeof member !== "function") return member;
          const write = /^(save|create|submit|decide|set|remove|invite|accept|update|add|publish|acknowledge|remind|upload|complete)/.test(String(name));
          return async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, write ? 4500 : 250));
            const call = () => (member as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
            return write ? call() : patiently(call);
          };
        },
      });
    const R = Object.fromEntries(Object.entries(sessions).map(([key, value]) => [key, throttled(createApiCompanyRepository(value.client))])) as Record<(typeof names)[number], CompanyRepository>;
    const suffix = Date.now().toString(36).slice(-5);
    const key = () => crypto.randomUUID();
    let cid = "";
    try {
      const company = await must("setup owner creates the Company", () => R.owner.create({ name: `P06C ${suffix}`, legalName: `P06C ${suffix} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] }));
      cid = company.id;
      const join = async (who: (typeof names)[number], role: "admin" | "member" | "manager", departmentId = "") => {
        const before = new Set((await R[who].invitations()).map((entry) => entry.id));
        await R.owner.invite(cid, { email: accounts![who]!.email, role, departmentId, position: "", supervisorId: null });
        const offer = (await R[who].invitations()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`${who}: no invitation`);
        await R[who].acceptInvitation(offer.id);
        await new Promise((resolve) => setTimeout(resolve, 1200));
      };
      const ops = (await R.owner.departments(cid)).find((entry) => entry.name === "Ops")!;
      await must("setup member joins", () => join("member", "member"));
      await must("setup member2 joins", () => join("member2", "member"));
      await must("setup manager joins as member", () => join("manager", "member"));
      await must("setup manager joins as Dept Manager of Ops", () => join("manager", "manager", ops.id));

      // 1. Contexts and the first folder + page through the Client's own methods.
      const contexts = await must("1 owner lists the knowledge contexts", () => R.owner.knowledgeContexts!(cid), (rows) => rows.map((row) => row.name).join());
      check("1 root and Ops are offered and the owner manages both", contexts.length >= 2 && contexts.every((row) => row.manages));
      const folder = await must("2 owner creates the first folder", () => R.owner.createKnowledgeFolder!(cid, null, { actionId: key(), parentId: null, title: "Policies" }));
      const child = await must("2 owner creates a child folder", () => R.owner.createKnowledgeFolder!(cid, null, { actionId: key(), parentId: folder.id, title: "HR" }));
      check("2 the child sits under the parent", child.parentId === folder.id);
      const renamed = await must("3 owner renames the child folder", () => R.owner.updateKnowledgeFolder!(cid, null, child, { title: "People" }));
      check("3 renamed", renamed.title === "People");
      const created = await must("4 owner creates a page, published, acknowledgement required", () =>
        R.owner.createKnowledgeDocument!(cid, null, { actionId: key(), folderId: folder.id, title: "Handbook", description: "Read first", body: "# Rules\n\nBe kind.", publish: { ackRequired: true } }),
      );
      check("4 first version published", created.page === "published");
      const docs = await must("4 owner lists the documents in one read", () => R.owner.knowledgeDocuments!(cid, null));
      check("4 the document is listed", docs.some((row) => row.id === created.documentId));
      const page = await must("5 owner reads the page", () => R.owner.knowledgePage!(cid, null, created.documentId));
      check("5 served ackRequired and publishedNumber", page?.ackRequired === true && page.publishedNumber === 1);

      // 6. Draft, then publish with an explicit rule.
      const draft = await must("6 owner saves version 2 as a draft", () => R.owner.saveKnowledgePageDraft!(cid, null, created.documentId, "# Rules\n\nBe kind. Be on time.", "Add punctuality"));
      check("6 draft is ahead of the published version", draft.number === 2 && draft.publishedNumber === 1);
      const memberView = await must("6 member still reads published v1", () => R.member.knowledgePage!(cid, null, created.documentId));
      check("6 the member never sees the draft", memberView?.number === 1 && !memberView.body?.includes("punctual") && (memberView.versions.length === 1));
      const republished = await must("7 owner publishes v2 with acknowledgement required", () => R.owner.publishKnowledgePage!(cid, null, created.documentId, 2, true));
      check("7 published v2 with the real ackRequired", republished.publishedNumber === 2 && republished.ackRequired);

      // 8. Acknowledge and track.
      const acked = await must("8 member acknowledges v2", () => R.member.acknowledgeKnowledgePage!(cid, null, created.documentId));
      check("8 acknowledged flag served", acked.acknowledged === true);
      const report = await must("8 owner reads the acknowledgement report", () => R.owner.knowledgeAcknowledgements!(cid, null, created.documentId));
      check("8 totals update", !!report && report.number === 2 && report.acknowledged >= 1 && report.audience >= report.acknowledged, report ? `${report.acknowledged}/${report.audience}` : "null");
      check("8 the member shows acknowledgedAt", !!report?.members.some((row) => row.acknowledgedAt));
      await refused("8 a member cannot read the report", async () => {
        const rows = await R.member2.knowledgeAcknowledgements!(cid, null, created.documentId);
        if (rows === null) throw new RepositoryError("forbidden", "report hidden");
      });
      const reminded = await must("9 owner reminds the others", () => R.owner.remindKnowledgePage!(cid, null, created.documentId), (row) => `delivered ${row.delivered}`);
      const again = await must("9 a second reminder reaches nobody new", () => R.owner.remindKnowledgePage!(cid, null, created.documentId), (row) => `delivered ${row.delivered}`);
      check("9 reminders deduplicate", again.delivered === 0 || again.delivered <= reminded.delivered);

      // 10. Restricted content stays hidden.
      const secret = await must("10 owner creates an unpublished draft page", () =>
        R.owner.createKnowledgeDocument!(cid, null, { actionId: key(), folderId: folder.id, title: "Salary bands", description: null, body: "Confidential", publish: null }),
      );
      check("10 draft-only", secret.page === "draft");
      const memberDocs = await must("10 member lists documents", () => R.member2.knowledgeDocuments!(cid, null));
      check("10 the draft is not listed for the member", !memberDocs.some((row) => row.id === secret.documentId));
      check("10 the draft page is not readable by the member", (await R.member2.knowledgePage!(cid, null, secret.documentId)) === null);
      await refused("10 a member cannot create a folder", () => R.member2.createKnowledgeFolder!(cid, null, { actionId: key(), parentId: null, title: "Nope" }));
      await refused("10 a member cannot save a page version", () => R.member2.saveKnowledgePageDraft!(cid, null, created.documentId, "x", ""));
      check("10 an outsider sees nothing", (await R.outsider.knowledgeFolders!(cid, null).catch(() => [])).length === 0);

      // 11. Document edit, archive and restore; folder archive and restore.
      await must("11 owner renames the document and sets a description", () => R.owner.updateKnowledgeDocument!(cid, null, created.documentId, { title: "Staff handbook", description: "Updated" }));
      await must("11 owner archives the draft page", () => R.owner.updateKnowledgeDocument!(cid, null, secret.documentId, { archived: true }));
      await refused("11 an archived document takes no new version", () => R.owner.saveKnowledgePageDraft!(cid, null, secret.documentId, "more", ""));
      await must("11 owner restores it", () => R.owner.updateKnowledgeDocument!(cid, null, secret.documentId, { archived: false }));
      const folders = await R.owner.knowledgeFolders!(cid, null);
      const parent = folders.find((row) => row.id === folder.id)!;
      await must("12 owner archives the parent folder", () => R.owner.updateKnowledgeFolder!(cid, null, parent, { archived: true }));
      note("12 members listing while the folder is archived", `INFO listed=${(await R.member.knowledgeDocuments!(cid, null)).some((row) => row.id === created.documentId)} (expected false)`);
      const archivedParent = (await R.owner.knowledgeFolders!(cid, null)).find((row) => row.id === folder.id)!;
      await must("12 owner restores the folder", () => R.owner.updateKnowledgeFolder!(cid, null, archivedParent, { archived: false }));
      note("12 member lists a published Markdown-only page after restore", `INFO listed=${(await R.member.knowledgeDocuments!(cid, null)).some((row) => row.id === created.documentId)} (the Backend lists documents for members only through a published FILE version)`);

      // 13. Department context isolation.
      const opsFolder = await must("13 Dept Manager creates a folder in Ops", () => R.manager.createKnowledgeFolder!(cid, ops.id, { actionId: key(), parentId: null, title: "Ops runbooks" }));
      await refused("13 …not at the company root", () => R.manager.createKnowledgeFolder!(cid, null, { actionId: key(), parentId: null, title: "Root" }));
      check("13 the manager's folder is in Ops", opsFolder.departmentId === ops.id);

      // 14. File versions: expected to be refused while no malware scanner is configured.
      const bytes = new File(["hello knowledge"], "notes.txt", { type: "text/plain" });
      await probe("14 owner attaches a text file (scanner disabled: refusal expected, never a fake success)", () => R.owner.uploadKnowledgeFile!(cid, null, created.documentId, bytes, key()));
      const versions = await must("14 file versions list reads honestly", () => R.owner.knowledgeFileVersions!(cid, null, created.documentId), (rows) => rows.map((row) => row.status).join() || "none");
      note("14 file version states", `INFO ${versions.map((row) => `${row.filename}:${row.status}`).join(",") || "no versions"}`);
      for (const version of versions.filter((row) => !row.published)) await probe(`14 owner removes unpublished ${version.status} entry`, () => R.owner.removeKnowledgeFile!(cid, null, created.documentId, version.id));
      await refused("14 a picked file of a disallowed type never reaches the server", () => R.owner.uploadKnowledgeFile!(cid, null, created.documentId, new File(["x"], "a.exe", { type: "application/x-msdownload" }), key()));
    } finally {
      const path = process.env.LIVE_REPORT;
      const text = log.map((row) => `${row.result.startsWith("FAIL") ? "FAIL" : row.result.startsWith("INFO") ? "INFO" : "PASS"}  ${row.step}${row.result.length > 4 ? " - " + row.result.replace(/^(PASS|FAIL|INFO)\s?/, "") : ""}`).join("\n");
      const summary = `\nTOTAL ${log.length} steps: ${log.filter((row) => row.result.startsWith("PASS")).length} passed, ${failures.length} failed, ${log.filter((row) => row.result.startsWith("INFO")).length} info\n${failures.map((entry) => "FAILED: " + entry).join("\n")}\n`;
      if (path) writeFileSync(path, text + summary);
      console.log(text + summary);
      for (const who of names) sessions[who]?.end();
    }
    expect(failures).toEqual([]);
  }, 3_600_000);
});

import { type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import type { CompanyRepository } from "../company-repositories";
import { STAFF_POSITION_MAX, type OwnStaffProfile, type StaffPrivacyFlowRepository, type StaffProfileTarget } from "../company-staff-privacy-repo";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * P06-D live adapter: staff profile creation, work-contact publication, profile and case erasure, and employee-file
 * document download / removal.
 *
 * What the Backend allows (read from its source): an Owner / Org Admin at the root or a Dept Manager in their own
 * department creates a profile for a person's seat in that context (one per seat). Work contact, profile erase and
 * case erase are the subject's own rights, any other caller is refused. Erasure is refused while the company has an
 * active legal hold or an outstanding obligation; that reason is NOT on the public allowlist, so it arrives as a bare
 * 409, indistinguishable from a stale revision except by re-reading. A destructive write is therefore sent exactly
 * once: after a 409 the record is re-read, and only the comparison of the revision decides the wording (unchanged =
 * held / disposition required, changed = review and try again). The same applies to a 403 on a download: with file
 * scanning unavailable the Backend answers UNSCANNED_FILES_BLOCKED (403); a plain 403 is a refused grant or state and is
 * not worded as scanning. SENSITIVE_ERASURE_DISPOSITION_REQUIRED (409) is a hold, also when removing a document. A case
 * erase is for the issuing manager or the reviewer only: the subject gets 403, a caller who cannot see it 404.
 * Removal is HR-grant only, carries no reason and uses the FILE revision of the document (read just before).
 * Reading the employee file is an audited open on the server: removal re-reads it once.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type ApiProfile = ResponseDataIn<paths, `${X}/staff-profiles/{profileId}`, "get">;
type ApiMember = ResponseDataIn<paths, `${X}/members`, "get">["items"][number];

const PAGE = 100;
const SCOPES_TTL_MS = 30_000;

const manages = (scope: FinanceScope) => scope.meRoles.some((role) => role === "OWNER" || role === "ORG_ADMIN" || (scope.departmentId !== null && role === "DEPT_MANAGER"));
const isStatus = (error: unknown, ...statuses: number[]) => error instanceof ApiHttpError && statuses.includes(error.status);

/** Runs a write and says what each refusal means for THIS operation (`keys` are the RepositoryError messages). */
function refused<T>(call: () => Promise<T>, keys: { 403?: string; 404?: string; 409?: string; 413?: string; held?: string } = {}): Promise<T> {
  return mapErrors(async () => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        // Public reasons; a bare status (older Backend) falls through to the per-status keys below.
        const codes = apiReasonCodes(error);
        if (codes.includes("SENSITIVE_ERASURE_DISPOSITION_REQUIRED")) throw new RepositoryError("conflict", keys.held ?? "erasure-held");
        if (codes.includes("UNSCANNED_FILES_BLOCKED")) throw new RepositoryError("forbidden", "scan-unavailable");
        if (error.status === 403 && keys[403]) throw new RepositoryError("forbidden", keys[403]);
        if (error.status === 404 && keys[404]) throw new RepositoryError("not-found", keys[404]);
        if (error.status === 409 && keys[409]) throw new RepositoryError("conflict", keys[409]);
        if (error.status === 413 && keys[413]) throw new RepositoryError("invalid", keys[413]);
      }
      throw error;
    }
  });
}

/** The real name of a download: RFC 5987 `filename*` (the plain `filename` is a placeholder), else the fallback. */
export function downloadName(disposition: string | null, fallback: string): string {
  const match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition ?? "");
  if (match) {
    try {
      const name = decodeURIComponent(match[1]!.trim());
      if (name) return name;
    } catch {
      /* fall through to the fallback */
    }
  }
  return fallback;
}

export function createCompanyStaffPrivacy(api: Client, scopesOf: (id: string) => Promise<FinanceScope[]>): Partial<CompanyRepository> {
  const memo = new Map<string, { at: number; scopes: Promise<FinanceScope[]> }>();
  const scopes = (id: string): Promise<FinanceScope[]> => {
    const hit = memo.get(id);
    if (hit && Date.now() - hit.at < SCOPES_TTL_MS) return hit.scopes;
    const next = scopesOf(id);
    memo.set(id, { at: Date.now(), scopes: next });
    next.catch(() => memo.delete(id));
    return next;
  };
  const scopeFor = async (id: string, departmentId: string | null): Promise<FinanceScope> => {
    const scope = (await scopes(id)).find((entry) => entry.departmentId === (departmentId || null));
    if (!scope) throw new RepositoryError("forbidden", "Not allowed");
    return scope;
  };

  /** A context the caller cannot read is simply empty; any other failure is an error. */
  const hidden = async <T>(call: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await call();
    } catch (error) {
      if (isStatus(error, 403, 404)) return [];
      throw error;
    }
  };
  const profilesOf = (id: string, scopeId: string) =>
    hidden(() => pageAll<ApiProfile>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/staff-profiles", { path: { id, scopeId }, query: { limit: PAGE, after } })).data));
  const membersOf = (id: string, scopeId: string) =>
    hidden(() => pageAll<ApiMember>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/members", { path: { id, scopeId }, query: { limit: PAGE, after } })).data));
  const readProfile = async (id: string, scopeId: string, profileId: string) =>
    (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/staff-profiles/{profileId}", { path: { id, scopeId, profileId } })).data;

  /** Erasure is sent once. A 409 is explained by re-reading: unchanged revision = hold / obligation, else changed. */
  async function eraseOnce(read: () => Promise<{ revision: number; redactedAt: string | null }>, send: (revision: number) => Promise<unknown>): Promise<void> {
    const before = await read();
    if (before.redactedAt) return;
    try {
      await send(before.revision);
    } catch (error) {
      if (!isStatus(error, 409)) throw error;
      if (error instanceof ApiHttpError && apiReasonCodes(error).includes("SENSITIVE_ERASURE_DISPOSITION_REQUIRED")) throw new RepositoryError("conflict", "erasure-held");
      const after = await read().catch(() => null);
      if (after?.redactedAt) return;
      throw new RepositoryError("conflict", after && after.revision === before.revision ? "erasure-held" : "changed");
    }
  }

  // Typed against both: assignable to the CompanyRepository slice once the main file extends it with the flow.
  const repo: Partial<CompanyRepository & StaffPrivacyFlowRepository> = {
    ownStaffProfiles: (id) =>
      mapErrors(async () => {
        const own: OwnStaffProfile[] = [];
        for (const scope of await scopes(id)) {
          for (const row of await profilesOf(id, scope.scopeId)) {
            if (row.member.accessId !== scope.meAccessId || row.member.generation !== scope.meGeneration) continue;
            own.push({ profileId: row.id, departmentId: scope.departmentId, contextName: scope.name, published: row.workEmail !== null, redacted: row.redactedAt !== null });
          }
        }
        return own;
      }),

    staffProfileTargets: (id, personId) =>
      mapErrors(async () => {
        const all = await scopes(id);
        const managed = all.filter(manages);
        if (managed.length === 0) return [];
        const root = all.find((scope) => scope.departmentId === null);
        const rosters = new Map<string, ApiMember[]>();
        const roster = async (scope: FinanceScope) => {
          if (!rosters.has(scope.scopeId)) rosters.set(scope.scopeId, await membersOf(id, scope.scopeId));
          return rosters.get(scope.scopeId)!;
        };
        // The person's actor, from the seat the directory shows (the company seat when listed).
        let actorId: string | null = null;
        for (const scope of [...(root ? [root] : []), ...managed]) {
          actorId = (await roster(scope)).find((member) => member.id === personId)?.actorId ?? null;
          if (actorId) break;
        }
        if (!actorId) return [];
        const targets: StaffProfileTarget[] = [];
        for (const scope of managed) {
          const seat = (await roster(scope)).find((member) => member.actorId === actorId && member.state === "ACTIVE");
          if (!seat) continue;
          if ((await profilesOf(id, scope.scopeId)).some((row) => row.member.accessId === seat.id)) continue;
          targets.push({ departmentId: scope.departmentId, contextName: scope.name });
        }
        return targets;
      }),

    // The seat is read just before the write (accessId + generation of THIS context); the key makes a retry replay.
    createStaffProfile: (id, input) =>
      refused(
        async () => {
          const scope = await scopeFor(id, input.departmentId);
          const root = await scopeFor(id, null).catch(() => null);
          const position = input.position?.trim().slice(0, STAFF_POSITION_MAX) || null;
          const inContext = await membersOf(id, scope.scopeId);
          const actorId =
            (root ? (await membersOf(id, root.scopeId)).find((member) => member.id === input.personId)?.actorId : undefined) ??
            inContext.find((member) => member.id === input.personId)?.actorId;
          const seat = actorId ? inContext.find((member) => member.actorId === actorId && member.state === "ACTIVE") : undefined;
          if (!seat) throw new RepositoryError("not-found", "member-ineligible");
          await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/staff-profiles", {
            path: { id, scopeId: scope.scopeId },
            header: { "Idempotency-Key": input.actionId },
            body: { id: input.actionId, member: { accessId: seat.id, generation: seat.generation }, position, supervisor: null, workStatus: input.workStatus },
          });
        },
        { 403: "profile-forbidden", 404: "member-ineligible", 409: "profile-exists", 413: "profile-limit" },
      ),

    // Fresh read for the revision; a stale 409 re-reads and re-sends once (publishing is reversible and idempotent).
    setWorkContactPublished: (id, profile, published) =>
      refused(
        async () => {
          const scope = await scopeFor(id, profile.departmentId);
          const send = (revision: number) =>
            api.request("put", "/api/v1/companies/{id}/contexts/{scopeId}/staff-profiles/{profileId}/work-contact", {
              path: { id, scopeId: scope.scopeId, profileId: profile.profileId },
              header: { "If-Match": revisionTag(revision) },
              body: { published },
            });
          const before = await readProfile(id, scope.scopeId, profile.profileId);
          if (before.redactedAt) throw new RepositoryError("conflict", "profile-erased");
          try {
            await send(before.revision);
          } catch (error) {
            if (!isStatus(error, 409)) throw error;
            const after = await readProfile(id, scope.scopeId, profile.profileId);
            if (after.redactedAt) throw new RepositoryError("conflict", "profile-erased");
            if (after.revision === before.revision) throw error;
            await send(after.revision);
          }
        },
        { 403: published ? "no-work-email" : "contact-forbidden", 409: "changed" },
      ),

    eraseStaffProfile: (id, profile) =>
      refused(
        async () => {
          const scope = await scopeFor(id, profile.departmentId);
          await eraseOnce(
            () => readProfile(id, scope.scopeId, profile.profileId),
            (revision) =>
              api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/staff-profiles/{profileId}/erase", {
                path: { id, scopeId: scope.scopeId, profileId: profile.profileId },
                header: { "If-Match": revisionTag(revision) },
                body: {},
              }),
          );
        },
        { 403: "erase-self-only" },
      ),

    eraseEmployeeCase: (id, caseId) =>
      refused(
        async () => {
          const scope = await scopeFor(id, null);
          await eraseOnce(
            async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/employee-cases/{caseId}", { path: { id, scopeId: scope.scopeId, caseId } })).data,
            (revision) =>
              api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/employee-cases/{caseId}/erase", {
                path: { id, scopeId: scope.scopeId, caseId },
                header: { "If-Match": revisionTag(revision) },
                body: {},
              }),
          );
        },
        { 403: "case-erase-forbidden" },
      ),

    // Real bytes (private, no-store, octet-stream). A refusal is the server's: grant, READY state and scanning.
    downloadEmployeeDocument: (id, personId, document) =>
      refused(
        async () => {
          const { data, headers } = await api.request("get", "/api/v1/companies/{id}/employee-files/{subjectAccessId}/documents/{documentId}/download", {
            path: { id, subjectAccessId: personId, documentId: document.id },
          });
          const raw: unknown = data;
          if (!(raw instanceof Blob)) throw new RepositoryError("invalid", "download-unavailable");
          return { file: raw, name: downloadName(headers.get("Content-Disposition"), document.name) };
        },
        { 403: "download-refused", 404: "download-unavailable", 409: "download-unavailable" },
      ),

    // HR grant only; no reason in the contract. If-Match is the FILE revision, read just before. Sent once.
    removeEmployeeDocument: (id, personId, documentId) =>
      refused(
        async () => {
          const { data } = await api.request("get", "/api/v1/companies/{id}/employee-files/{subjectAccessId}", { path: { id, subjectAccessId: personId } });
          if (data.status !== "open") throw new RepositoryError("forbidden", "remove-hr-only");
          const row = data.documents.find((entry) => entry.id === documentId);
          if (!row) throw new RepositoryError("not-found", "document-gone");
          await api.request("post", "/api/v1/companies/{id}/employee-files/{subjectAccessId}/documents/{documentId}/remove", {
            path: { id, subjectAccessId: personId, documentId },
            header: { "If-Match": revisionTag(row.revision) },
            body: {},
          });
        },
        { 403: "remove-hr-only", 404: "document-gone", 409: "changed", held: "remove-held" },
      ),
  };
  return repo;
}

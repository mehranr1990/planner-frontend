/*
 * P06-D · Staff profile creation / work-contact / erasure, employee-case erasure and employee-file document
 * download / removal (live only). Every method is optional on CompanyRepository and reported as "unsupported" in
 * demo mode, never faked.
 *
 * Backend rules the types reflect (read from its source):
 * - Create profile: an Owner / Org Admin at the company root, or a Dept Manager in their own department. The
 *   member is the person's seat IN THAT CONTEXT (accessId + generation); one profile per seat.
 * - Work contact, profile erase and case erase are the SUBJECT's own rights: any other caller (manager, HR) is
 *   refused. Work contact is a publish / hide switch only (the server supplies the account's verified e-mail).
 *   Erasure is refused while the company has an active legal hold or an outstanding retention obligation.
 * - Document download: the subject or a holder of an HR grant; the server re-checks the grant and that the file is
 *   READY (malware scanning is the server's decision). Removal: HR grant only, no reason in the contract.
 */

/** The caller's own staff profile in one context. */
export interface OwnStaffProfile {
  profileId: string;
  /** Department / unit id, or null for the company root. */
  departmentId: string | null;
  contextName: string;
  /** The work e-mail is shown in the directory. */
  published: boolean;
  /** Already erased (personal fields cleared). */
  redacted: boolean;
}

/** A context where the caller may create this person's staff profile. */
export interface StaffProfileTarget {
  departmentId: string | null;
  contextName: string;
}

export interface NewStaffProfileInput {
  /** One id per user action: the profile id and the Idempotency-Key, so a retry replays the same request. */
  actionId: string;
  personId: string;
  departmentId: string | null;
  position: string | null;
  workStatus: "ACTIVE" | "INACTIVE";
}

export interface EmployeeDocumentDownload {
  file: Blob;
  name: string;
}

export const STAFF_POSITION_MAX = 300;

export interface StaffPrivacyFlowRepository {
  /** The caller's own profile(s), one per context that has one (the person may sit in several). */
  ownStaffProfiles: (id: string) => Promise<OwnStaffProfile[]>;
  /** Contexts where the caller manages, the person holds an active seat and has no profile yet. */
  staffProfileTargets: (id: string, personId: string) => Promise<StaffProfileTarget[]>;
  createStaffProfile: (id: string, input: NewStaffProfileInput) => Promise<void>;
  /** Publishes (the account's verified work e-mail) or hides the caller's work e-mail. */
  setWorkContactPublished: (id: string, profile: OwnStaffProfile, published: boolean) => Promise<void>;
  eraseStaffProfile: (id: string, profile: OwnStaffProfile) => Promise<void>;
  /** The subject erases a corrective case about themself (reason, evidence and entry texts are cleared). */
  eraseEmployeeCase: (id: string, caseId: string) => Promise<void>;
  downloadEmployeeDocument: (id: string, personId: string, document: { id: string; name: string }) => Promise<EmployeeDocumentDownload>;
  removeEmployeeDocument: (id: string, personId: string, documentId: string) => Promise<void>;
}

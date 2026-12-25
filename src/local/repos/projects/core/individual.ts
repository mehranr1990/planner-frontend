import { LOCAL_USER_ID } from "../shared";
import type { ProjectRow } from "./rows";

/*
 * P12 D-11: "individual" is a derived predicate, never a stored flag. Exactly one ACTIVE member who is the primary
 * owner, no pending membership invitation, no guest grant/offer, no Team reference and keyOwnerTeamId null,
 * association INDEPENDENT, custody ACTIVE.
 *
 * Offline this can only ever be "locally known": a local-only Project has no collaboration data at all, so it is
 * individual by construction; a linked Project is judged on the last membership facts a sync observed, which says
 * nothing about changes made on the server since. The result therefore always carries `authoritative: false`.
 */
export interface ProjectMembershipFacts {
  /** Epoch ms when a sync observed these facts. */
  observedAt: number;
  activeMemberIds: readonly string[];
  primaryOwnerId: string | null;
  pendingInvitations: number;
  guestGrants: number;
  teamIds: readonly string[];
  keyOwnerTeamId: string | null;
  association: "INDEPENDENT" | "TEAM" | "COMPANY";
  custody: "ACTIVE" | "FROZEN" | "ARCHIVED";
}

export type NotIndividualReason =
  | "member-count"
  | "owner-not-primary"
  | "pending-invitation"
  | "guest-grant"
  | "team-reference"
  | "key-owner-team"
  | "association"
  | "custody";

export interface IndividualVerdict {
  individual: boolean;
  reasons: readonly NotIndividualReason[];
  /** local-only: by construction (no remote facts); last-known-remote: judged on `observedAt` facts. */
  basis: "local-only" | "last-known-remote";
  /** Always false: offline knowledge never covers membership changes the device has not seen. */
  authoritative: false;
  observedAt: number | null;
}

/** The D-11 predicate over one set of membership facts. */
export function evaluateMembershipFacts(facts: ProjectMembershipFacts): readonly NotIndividualReason[] {
  const reasons: NotIndividualReason[] = [];
  if (facts.activeMemberIds.length !== 1) reasons.push("member-count");
  else if (facts.primaryOwnerId === null || facts.activeMemberIds[0] !== facts.primaryOwnerId) reasons.push("owner-not-primary");
  if (facts.pendingInvitations > 0) reasons.push("pending-invitation");
  if (facts.guestGrants > 0) reasons.push("guest-grant");
  if (facts.teamIds.length > 0) reasons.push("team-reference");
  if (facts.keyOwnerTeamId !== null) reasons.push("key-owner-team");
  if (facts.association !== "INDEPENDENT") reasons.push("association");
  if (facts.custody !== "ACTIVE") reasons.push("custody");
  return reasons;
}

/** What this device knows. A row without remote facts is local-only (individual by construction). */
export function locallyKnownIndividual(row: Pick<ProjectRow, "remote">): IndividualVerdict {
  if (!row.remote) return { individual: true, reasons: [], basis: "local-only", authoritative: false, observedAt: null };
  const reasons = evaluateMembershipFacts(row.remote);
  return { individual: reasons.length === 0, reasons, basis: "last-known-remote", authoritative: false, observedAt: row.remote.observedAt };
}

/** Facts for a Project that only has the local person: the shape a local-only row implies (for tests and exports). */
export function localOnlyFacts(observedAt: number): ProjectMembershipFacts {
  return {
    observedAt,
    activeMemberIds: [LOCAL_USER_ID],
    primaryOwnerId: LOCAL_USER_ID,
    pendingInvitations: 0,
    guestGrants: 0,
    teamIds: [],
    keyOwnerTeamId: null,
    association: "INDEPENDENT",
    custody: "ACTIVE",
  };
}

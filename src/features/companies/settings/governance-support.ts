"use client";

import { useRef } from "react";
import { ApiHttpError } from "@/api/errors";
import type { AccessMember, GovernanceRole, PolicyKey, PolicyRule } from "@/data/company-governance-repo";
import { RepositoryError } from "@/data/repositories";

/*
 * P06-D · shared by the governance panels (Settings) and the Departments chart and transfer history. The key
 * (`CompanyGovernance.errors.<key>`) that explains a refused call: the server's own reason travels as the
 * RepositoryError message; anything unknown falls back to the generic key of its kind, so a refusal is always said
 * as a refusal and a failure is never shown as an empty list.
 */

export const GOVERNANCE_REASONS = [
  "stale",
  "rejected",
  "override-required",
  "too-many",
  "member-changed",
  "review-conflict",
  "reason-required",
  "reason-too-long",
  "duplicate-key",
  "duplicate-role",
  "override-mode",
  "self-review",
] as const;

export type GovernanceErrorKey = (typeof GOVERNANCE_REASONS)[number] | "forbidden" | "invalid" | "unsupported" | "notFound" | "busy" | "failed";

export function governanceErrorKey(error: unknown): GovernanceErrorKey {
  if (error instanceof ApiHttpError && error.status === 429) return "busy";
  if (!(error instanceof RepositoryError)) return "failed";
  if ((GOVERNANCE_REASONS as readonly string[]).includes(error.message)) return error.message as GovernanceErrorKey;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "stale";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}

/** A refusal that will not change on retry (no permission, not served). */
export const isGovernanceRefusal = (error: unknown): boolean => error instanceof RepositoryError && ["forbidden", "unsupported"].includes(error.code);

/**
 * One id per user action, kept while the same input is retried (the server replays the same review) and renewed when
 * the input changes (a different body under the same key would be refused).
 */
export function useActionId(fingerprint: string): () => string {
  const held = useRef<{ fingerprint: string; id: string } | null>(null);
  return () => {
    if (!held.current || held.current.fingerprint !== fingerprint) held.current = { fingerprint, id: crypto.randomUUID() };
    return held.current.id;
  };
}

/** The name of a member, or a neutral fallback built from the last characters of the access id (never a guess). */
export function memberLabel(member: Pick<AccessMember, "name" | "accessId">, unnamed: (suffix: string) => string): string {
  return member.name || unnamed(member.accessId.slice(-4));
}

export interface PolicyRemoval {
  key: PolicyKey;
  /** Roles that can read under the published rule but not under the draft. */
  roles: GovernanceRole[];
  /** The whole rule is gone from the draft. */
  ruleRemoved: boolean;
}

/** What a replace-all publish takes away compared with the published rules: roles dropped from a rule, or a rule dropped entirely. */
export function policyRemovals(published: readonly PolicyRule[], draft: readonly PolicyRule[]): PolicyRemoval[] {
  const out: PolicyRemoval[] = [];
  for (const before of published) {
    const after = draft.find((rule) => rule.key === before.key);
    const roles = before.roles.filter((role) => !after?.roles.includes(role));
    if (roles.length > 0) out.push({ key: before.key, roles, ruleRemoved: !after });
  }
  return out;
}

/** Removing the structure read from Owner / Org Admin makes reports and the audit log answer "not found" until it is published again. */
export const lockoutRemoval = (removals: readonly PolicyRemoval[]): boolean =>
  removals.some((removal) => removal.key === "structure.read" && removal.roles.some((role) => role === "OWNER" || role === "ORG_ADMIN"));

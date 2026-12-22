"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { ApiHttpError } from "@/api/errors";
import type { ReimbursementRequest } from "@/data/company-reimbursement-repo";
import { RepositoryError } from "@/data/repositories";
import { useDepartments } from "@/data/company-queries";
import { formatDecimal } from "@/lib/locale/decimal";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";

/*
 * P06-B · shared pieces of the live reimbursement screens: exact money text, the finance contexts the caller can open,
 * stable per-action idempotency keys, and one mapping from a refused call to the key of its explanation.
 */

/** "1,234.50 IRR" — exact decimal text in the caller's digit system; never a Number. */
export function useDecimalText() {
  const { digits } = useCompanyFormat(null);
  return (value: string, currency?: string) => `${formatDecimal(value, digits)}${currency ? ` ${currency}` : ""}`;
}

export interface FlowContext {
  key: string;
  departmentId: string | null;
  name: string;
  /** Owner / Org Admin, or the Dept Manager of that department: may record payments and use payment runs (the server checks every write). */
  manager: boolean;
}

/**
 * The finance contexts to read: the department the viewer narrowed to, else the company root (Owner / Org Admin), the
 * departments they manage and the ones they sit in. Only one context is read at a time, so a screen never fans out.
 */
export function useFlowContexts(): FlowContext[] {
  const { company, capabilities, myDepartmentIds, departmentId } = useCompany();
  const t = useTranslations("CompanyReimbursementFlow");
  const departments = useDepartments(company.id);
  const nameOf = (id: string) => departments.data?.find((department) => department.id === id)?.name ?? t("context.department");
  const ids = departmentId ? [departmentId] : [...new Set([...capabilities.managedDepartmentIds, ...myDepartmentIds])];
  const root = departmentId ? [] : capabilities.allDepartments || ids.length === 0 ? [null] : [];
  const manager = (id: string | null) => capabilities.settleReimbursements || (id !== null && capabilities.managedDepartmentIds.includes(id));
  return [
    ...root.map((): FlowContext => ({ key: "root", departmentId: null, name: t("context.root", { name: company.name }), manager: manager(null) })),
    ...ids.map((id): FlowContext => ({ key: id, departmentId: id, name: nameOf(id), manager: manager(id) })),
  ];
}

/**
 * One idempotency key per distinct user action: the same action retried (same signature) reuses its key, so a replay can
 * never create a second record; a changed action gets a new key; `done` retires the key after success.
 */
export function useActionKeys() {
  const keys = useRef(new Map<string, string>());
  return {
    keyFor(signature: string): string {
      let key = keys.current.get(signature);
      if (!key) {
        key = crypto.randomUUID();
        keys.current.set(signature, key);
      }
      return key;
    },
    done(signature: string) {
      keys.current.delete(signature);
    },
  };
}

export const FLOW_REASONS = [
  "invalid-money",
  "reason-required",
  "label-required",
  "items-required",
  "reference-required",
  "no-policy",
  "not-routed",
  "route-refused",
  "policy-applies",
  "policy-ambiguous",
  "policy-chain-mismatch",
  "already-submitted",
  "chain-controlled",
  "receipt-not-ready",
  "currency-required",
  "self-approval",
  "route-unsupported",
  "not-eligible",
  "run-closed",
  "run-item-changed",
  "balance-conflict",
  "source-superseded",
  "approved-expense-required",
  "duplicate-item",
  "currency-mismatch",
  "self-payment",
] as const;

export type FlowErrorKey = (typeof FLOW_REASONS)[number] | "forbidden" | "conflict" | "invalid" | "unsupported" | "notFound" | "rateLimited" | "failed";

/** The key of `CompanyReimbursementFlow.errors.<key>` for a refused call; a refusal is always said as a refusal. */
export function flowErrorKey(error: unknown): FlowErrorKey {
  if (error instanceof ApiHttpError && error.status === 429) return "rateLimited";
  if (!(error instanceof RepositoryError)) return "failed";
  if ((FLOW_REASONS as readonly string[]).includes(error.message)) return error.message as FlowErrorKey;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "conflict";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}

export const REQUEST_ACTIVE: readonly ReimbursementRequest["state"][] = ["draft", "submitted", "approved"];

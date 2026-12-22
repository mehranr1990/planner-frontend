"use client";

import { Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { SubmitRoute } from "@/data/company-domain";
import { useApprovals, useCompanyMutation, useSubmissionOptions } from "@/data/company-queries";
import { companyHref } from "@/features/navigation/contexts";
import Link from "next/link";
import { useCompany, useCompanyWritable } from "../company-gate";
import { financeErrorKey } from "./finance-errors";

/*
 * A pending budget change request goes through the approval workflow like an expense: first by policy, and only when
 * no policy applies through a chain the requester picks (CO-2). Once it is in an approval the control is replaced by a
 * link to it. Budget changes have no named-reviewer route.
 */
export function BudgetChangeApproval({ requestId, departmentId: scopeDepartmentId, canSubmit = true }: { requestId: string; departmentId: string | null; /** Only the person who raised the request may send it (the server refuses anyone else). */ canSubmit?: boolean }) {
  const t = useTranslations("CompanyFinance.budget");
  const tError = useTranslations("CompanyFinance.errors");
  const tChains = useTranslations("CompanyFinance.chains");
  const { company, capabilities } = useCompany();
  const writable = useCompanyWritable();
  const departmentId = scopeDepartmentId || null;
  const approvals = useApprovals(company.id);
  const [chooser, setChooser] = useState(false);
  const [chainId, setChainId] = useState("");
  const options = useSubmissionOptions(company.id, departmentId, chooser, "budget");
  const send = useCompanyMutation(company.id, (repo, id, route: SubmitRoute) => repo.submitBudgetChangeForApproval(id, departmentId, requestId, route));
  const existing = (approvals.data ?? []).find((approval) => approval.subject === "budget" && approval.subjectId === requestId);
  if (existing) {
    return (
      <Link href={`${companyHref(company.id, "approvals")}/${existing.id}`} className="text-xs font-bold underline">
        {t("inApproval")}
      </Link>
    );
  }
  if (!writable || !capabilities.requestBudgetChange || !canSubmit) return null;
  const reason = send.error ? financeErrorKey(send.error) : null;
  const run = (route: SubmitRoute) =>
    send.mutate(route, {
      onSuccess: () => toast({ title: t("sent") }),
      onError: (error) => {
        if (route.kind === "policy" && ["no-policy", "not-routed"].includes(financeErrorKey(error))) setChooser(true);
      },
    });
  const chains = options.data?.chains ?? [];
  return (
    <div className="flex flex-col gap-2">
      {!chooser ? (
        <Button size="sm" className="gap-1.5 self-start" disabled={send.isPending} onClick={() => run({ kind: "policy" })}>
          <Icon icon={Send} size={14} />
          {t("send")}
        </Button>
      ) : (
        <div className="flex flex-col gap-2 rounded-row bg-subtle px-3 py-3">
          <InlineAlert tone="info" title={t("noPolicyTitle")} description={t("noPolicyBody")} />
          {options.data && chains.length === 0 ? <InlineAlert tone="warning" title={t("noChains")} /> : null}
          <Field>
            <FieldLabel>{t("chain")}</FieldLabel>
            <Select value={chainId} onValueChange={setChainId} placeholder={t("chooseChain")} disabled={chains.length === 0}>
              {chains.map((chain) => (
                <SelectItem key={chain.id} value={chain.id}>
                  {chain.title} · {tChains("version", { n: chain.version })}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Button size="sm" className="gap-1.5 self-start" disabled={!chainId || send.isPending} onClick={() => run({ kind: "chain", workflowVersionId: chainId })}>
            <Icon icon={Send} size={14} />
            {t("send")}
          </Button>
        </div>
      )}
      {reason && reason !== "no-policy" && reason !== "not-routed" ? <InlineAlert tone="danger" title={t("refused")} description={tError(reason)} /> : null}
    </div>
  );
}

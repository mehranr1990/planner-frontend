"use client";

import { Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { Expense, SubmitRoute } from "@/data/company-domain";
import { useCompanyMutation, useSubmissionOptions } from "@/data/company-queries";
import { useCompany } from "../company-gate";
import { financeErrorKey } from "./finance-errors";

/*
 * Sends one saved expense for approval (CO-2 / CO-9). The first try is always "by policy": the server picks the chain
 * a matching policy requires. Only when the server says no policy applies does this offer the two other ways — a
 * published approval chain, or one named reviewer (the legacy direct path). The Client never works out which policy
 * applies, and a policy that applies can never be bypassed: the server refuses a hand-picked route then, and that
 * refusal is shown here with its reason.
 */

type Way = "chain" | "reviewer";

export function ExpenseRoutePanel({ expense, startAtChooser = false, onSubmitted }: { expense: Expense; startAtChooser?: boolean; onSubmitted: (expense: Expense) => void }) {
  const t = useTranslations("CompanyFinance.route");
  const tError = useTranslations("CompanyFinance.errors");
  const { company, me } = useCompany();
  const departmentId = expense.departmentId || null;
  const [chooser, setChooser] = useState(startAtChooser);
  const [way, setWay] = useState<Way | null>(null);
  const [chainId, setChainId] = useState("");
  const [reviewerId, setReviewerId] = useState("");
  const options = useSubmissionOptions(company.id, departmentId, chooser);
  const send = useCompanyMutation(company.id, (repo, id, route: SubmitRoute) => repo.submitExpense(id, expense.id, route));
  const reviewers = (options.data?.reviewers ?? []).filter((person) => person.accessId !== expense.authorId && person.accessId !== me.id);
  const chains = options.data?.chains ?? [];
  const chosenWay: Way | null = way ?? (chains.length > 0 ? "chain" : reviewers.length > 0 ? "reviewer" : null);
  const reason = send.error ? financeErrorKey(send.error) : null;
  const run = (route: SubmitRoute) =>
    send.mutate(route, {
      onSuccess: (saved) => {
        toast({ title: t("sent") });
        onSubmitted(saved);
      },
      onError: (error) => {
        if (route.kind === "policy" && ["no-policy", "not-routed"].includes(financeErrorKey(error))) setChooser(true);
      },
    });

  if (!chooser) {
    return (
      <div className="flex flex-col gap-2">
        <Button className="gap-2 self-start" disabled={send.isPending} onClick={() => run({ kind: "policy" })}>
          <Icon icon={Send} size={16} />
          {t("send")}
        </Button>
        {reason && reason !== "no-policy" && reason !== "not-routed" ? <InlineAlert tone="danger" title={t("refused")} description={tError(reason)} /> : null}
      </div>
    );
  }
  const route: SubmitRoute | null =
    chosenWay === "chain" && chainId ? { kind: "chain", workflowVersionId: chainId } : chosenWay === "reviewer" && reviewerId ? { kind: "reviewer", accessId: reviewerId, generation: reviewers.find((person) => person.accessId === reviewerId)?.generation ?? 0 } : null;
  return (
    <div className="flex flex-col gap-3 rounded-card-sm bg-subtle px-3 py-3" role="group" aria-label={t("chooserLabel")}>
      <InlineAlert tone="info" title={t("noPolicyTitle")} description={t("noPolicyBody")} />
      {reason === "not-routed" ? <p className="text-xs text-fg-secondary">{tError("not-routed")}</p> : null}
      {options.isError ? <InlineAlert tone="warning" title={t("optionsFailed")} /> : null}
      {options.data && chains.length === 0 && reviewers.length === 0 ? <InlineAlert tone="warning" title={t("noWaysTitle")} description={t("noWays")} /> : null}
      {chains.length > 0 && reviewers.length > 0 ? (
        <Segmented<Way>
          label={t("way")}
          value={chosenWay ?? "chain"}
          onValueChange={setWay}
          options={[
            { value: "chain", label: t("wayChain") },
            { value: "reviewer", label: t("wayReviewer") },
          ]}
        />
      ) : null}
      {chosenWay === "chain" && chains.length > 0 ? (
        <Field>
          <FieldLabel>{t("chain")}</FieldLabel>
          <Select value={chainId} onValueChange={setChainId} placeholder={t("chooseChain")}>
            {chains.map((chain) => (
              <SelectItem key={chain.id} value={chain.id}>
                {chain.title} · {t("version", { n: chain.version })}
              </SelectItem>
            ))}
          </Select>
        </Field>
      ) : null}
      {chosenWay === "reviewer" && reviewers.length > 0 ? (
        <Field>
          <FieldLabel>{t("reviewer")}</FieldLabel>
          <Select value={reviewerId} onValueChange={setReviewerId} placeholder={t("chooseReviewer")}>
            {reviewers.map((person) => (
              <SelectItem key={person.accessId} value={person.accessId}>
                {person.name || person.accessId.slice(0, 8)}
              </SelectItem>
            ))}
          </Select>
        </Field>
      ) : null}
      {reason && reason !== "not-routed" && reason !== "no-policy" ? <InlineAlert tone="danger" title={t("refused")} description={tError(reason)} /> : null}
      <Button className="gap-2 self-start" disabled={!route || send.isPending} onClick={() => route && run(route)}>
        <Icon icon={Send} size={16} />
        {t("submit")}
      </Button>
    </div>
  );
}

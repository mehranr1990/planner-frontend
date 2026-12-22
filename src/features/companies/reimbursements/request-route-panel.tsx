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
import { useSubmissionOptions } from "@/data/company-queries";
import { useFlowMutation } from "@/data/company-reimbursement-queries";
import type { ReimbursementRequest } from "@/data/company-reimbursement-repo";
import { useCompany } from "../company-gate";
import { flowErrorKey } from "./flow-support";

/*
 * Sends one DRAFT reimbursement request for approval. The first try is always "by policy": the server picks the chain a
 * matching policy requires. Only when the server says no policy applies does this offer a published REIMBURSEMENT chain.
 * There is no named-reviewer path for reimbursements (the Backend has none), and a policy that applies can never be
 * bypassed: the server refuses a hand-picked chain then, and that refusal is shown with its reason.
 */
export function RequestRoutePanel({ request, onSubmitted }: { request: ReimbursementRequest; onSubmitted: () => void }) {
  const t = useTranslations("CompanyReimbursementFlow.route");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const [chooser, setChooser] = useState(false);
  const [chainId, setChainId] = useState("");
  const options = useSubmissionOptions(company.id, request.departmentId, chooser, "reimbursement");
  const send = useFlowMutation(company.id, (flow, route: SubmitRoute) => flow.submitReimbursement(company.id, request.departmentId, request.id, route));
  const chains = options.data?.chains ?? [];
  const reason = send.error ? flowErrorKey(send.error) : null;
  const run = (route: SubmitRoute) =>
    send.mutate(route, {
      onSuccess: () => {
        toast({ title: t("sent") });
        onSubmitted();
      },
      onError: (error) => {
        if (route.kind === "policy" && ["no-policy", "not-routed"].includes(flowErrorKey(error))) setChooser(true);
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
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-card-sm bg-subtle px-3 py-3" role="group" aria-label={t("chooserLabel")}>
      <InlineAlert tone="info" title={t("noPolicyTitle")} description={t("noPolicyBody")} />
      {reason === "not-routed" ? <p className="text-xs text-fg-secondary">{tError("not-routed")}</p> : null}
      {options.isError ? <InlineAlert tone="warning" title={t("optionsFailed")} /> : null}
      {options.data && chains.length === 0 ? <InlineAlert tone="warning" title={t("noChainsTitle")} description={t("noChains")} /> : null}
      {chains.length > 0 ? (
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
      {reason && reason !== "not-routed" && reason !== "no-policy" ? <InlineAlert tone="danger" title={t("refused")} description={tError(reason)} /> : null}
      <Button className="gap-2 self-start" disabled={!chainId || send.isPending} onClick={() => run({ kind: "chain", workflowVersionId: chainId })}>
        <Icon icon={Send} size={16} />
        {t("submit")}
      </Button>
    </div>
  );
}

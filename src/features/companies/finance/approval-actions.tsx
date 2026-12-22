"use client";

import { ArrowUpRight, CalendarClock, History, RotateCcw, Trash2, UserRoundPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { Approval } from "@/data/company-domain";
import { useApprovalActionState, useApprovalDelegations, useApprovalTimeline, useApproverCandidates, useCompanyMutation, useFinanceChains, useSubmissionOptions } from "@/data/company-queries";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { financeErrorKey } from "./finance-errors";
import { FinanceScopePicker, useFinanceScope } from "./finance-scope";

/*
 * P06-A · What an approval offers in live mode (CO-2): the server's own answer to "what may I do here?" (approve /
 * reject / escalate / restart), escalation to the stage's named alternate, restarting an active request through another
 * published chain, the approval's timeline, and the financial delegation dialog. Controls appear only when the server
 * says the action is allowed; a refusal still shows its reason.
 */

export function ApprovalLiveActions({ approval }: { approval: Approval }) {
  const t = useTranslations("CompanyFinance.approval");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const departmentId = approval.departmentId ?? null;
  const active = approval.status === "pending" && approval.subject !== "resources";
  const state = useApprovalActionState(company.id, departmentId, approval.id, active);
  const escalate = useCompanyMutation(company.id, (repo, id) => repo.escalateApproval(id, departmentId, approval.id));
  const [restarting, setRestarting] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  if (approval.subject === "resources") return null;
  const can = state.data;
  return (
    <div className="flex flex-col gap-3">
      {active && can && writable && (can.escalate || can.restart) ? (
        <div className="flex flex-wrap gap-2">
          {can.escalate ? (
            <ConfirmDialog
              title={t("escalateTitle")}
              description={t("escalateBody")}
              confirmLabel={t("escalate")}
              cancelLabel={t("cancel")}
              onConfirm={() => escalate.mutate(undefined, { onSuccess: () => toast({ title: t("escalated") }) })}
              trigger={
                <Button variant="secondary" size="sm" className="gap-1.5" disabled={escalate.isPending}>
                  <Icon icon={ArrowUpRight} size={14} />
                  {t("escalate")}
                </Button>
              }
            />
          ) : null}
          {can.restart ? (
            <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setRestarting(true)}>
              <Icon icon={RotateCcw} size={14} />
              {t("restart")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {escalate.isError ? <InlineAlert tone="danger" title={t("escalateFailed")} description={tError(financeErrorKey(escalate.error))} /> : null}
      <Button variant="ghost" size="sm" className="gap-1.5 self-start" aria-expanded={showTimeline} onClick={() => setShowTimeline((open) => !open)}>
        <Icon icon={History} size={14} />
        {t("timeline")}
      </Button>
      {showTimeline ? <Timeline approval={approval} /> : null}
      {restarting ? <RestartDialog approval={approval} onClose={() => setRestarting(false)} /> : null}
    </div>
  );
}

function Timeline({ approval }: { approval: Approval }) {
  const t = useTranslations("CompanyFinance.approval");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const timeline = useApprovalTimeline(company.id, approval.departmentId ?? null, approval.id);
  if (timeline.isError) return <InlineAlert tone="danger" title={t("timelineFailed")} />;
  if (!timeline.data) return <AccessLoading />;
  if (timeline.data.length === 0) return <EmptyState title={t("timelineEmpty")} size="compact" />;
  return (
    <ol className="flex flex-col gap-1.5" aria-label={t("timeline")}>
      {timeline.data.map((row) => (
        <li key={row.id} className="flex flex-col gap-0.5 rounded-row px-3 py-2 inset-ring inset-ring-line">
          <span className="text-xs font-bold text-fg">
            {t.has(`action.${row.action}` as "action.SUBMIT") ? t(`action.${row.action}` as "action.SUBMIT") : row.action} · {format.day(row.at.slice(0, 10))}
          </span>
          <span className="text-xs text-fg-secondary">
            {row.reviewerName ? <bdi>{row.reviewerName}</bdi> : null}
            {row.viaDelegation ? ` · ${t("viaDelegation")}` : ""}
            {row.reason ? (
              <>
                {" · "}“<bdi>{row.reason}</bdi>”
              </>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function RestartDialog({ approval, onClose }: { approval: Approval; onClose: () => void }) {
  const t = useTranslations("CompanyFinance.approval.restartDialog");
  const tError = useTranslations("CompanyFinance.errors");
  const tChains = useTranslations("CompanyFinance.chains");
  const { company } = useCompany();
  const departmentId = approval.departmentId ?? null;
  const options = useSubmissionOptions(company.id, departmentId);
  const [chainId, setChainId] = useState("");
  const restart = useCompanyMutation(company.id, (repo, id, versionId: string) => repo.restartApproval(id, departmentId, approval.id, versionId));
  const chains = options.data?.chains ?? [];
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <div className="flex flex-col gap-4">
          {!options.data ? <AccessLoading /> : null}
          {options.data && chains.length === 0 ? <InlineAlert tone="warning" title={t("noChains")} /> : null}
          <Field>
            <FieldLabel>{t("chain")}</FieldLabel>
            <Select value={chainId} onValueChange={setChainId} placeholder={t("choose")} disabled={chains.length === 0}>
              {chains.map((chain) => (
                <SelectItem key={chain.id} value={chain.id}>
                  {chain.title} · {tChains("version", { n: chain.version })}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <p className="text-xs text-fg-secondary">{t("rules")}</p>
          {restart.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(restart.error))} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={!chainId || restart.isPending}
              onClick={() =>
                restart.mutate(chainId, {
                  onSuccess: () => {
                    toast({ title: t("done") });
                    onClose();
                  },
                })
              }
            >
              {t("confirm")}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ── delegation: approving on someone's behalf for one chain version and a window (never an access grant) ── */

export function DelegationDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("CompanyFinance.delegation");
  const tError = useTranslations("CompanyFinance.errors");
  const tChains = useTranslations("CompanyFinance.chains");
  const { company, me } = useCompany();
  const format = useCompanyFormat(company.currency);
  const writable = useCompanyWritable();
  const scope = useFinanceScope();
  const delegations = useApprovalDelegations(company.id, scope.departmentId, scope.options.length > 0);
  const candidates = useApproverCandidates(company.id, scope.departmentId, scope.options.length > 0);
  const chains = useFinanceChains(company.id, scope.departmentId, scope.options.length > 0);
  const [delegate, setDelegate] = useState("");
  const [chainId, setChainId] = useState("");
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [touched, setTouched] = useState(false);
  const create = useCompanyMutation(company.id, (repo, id, input: { delegate: { accessId: string; generation: number; name: string }; workflowVersionId: string; validFrom: string; expiresAt: string }) =>
    repo.createApprovalDelegation(id, scope.departmentId, input),
  );
  const revoke = useCompanyMutation(company.id, (repo, id, delegationId: string) => repo.revokeApprovalDelegation(id, scope.departmentId, delegationId));
  const people = (candidates.data ?? []).filter((person) => person.accessId !== me.id);
  const published = (chains.data ?? []).filter((chain) => chain.status === "published");
  const chainLabel = (versionId: string) => {
    const chain = (chains.data ?? []).find((entry) => entry.id === versionId);
    return chain ? `${chain.title} · ${tChains("version", { n: chain.version })}` : t("aChain");
  };
  const windowProblem = !from || !until || Date.parse(until) <= Date.parse(from);
  const submit = () => {
    setTouched(true);
    const person = people.find((entry) => entry.accessId === delegate);
    if (!person || !chainId || windowProblem) return;
    create.mutate(
      { delegate: person, workflowVersionId: chainId, validFrom: new Date(from).toISOString(), expiresAt: new Date(until).toISOString() },
      {
        onSuccess: () => {
          toast({ title: t("created") });
          setDelegate("");
          setChainId("");
          setFrom("");
          setUntil("");
          setTouched(false);
        },
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")} size="lg">
        <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pe-1">
          <FinanceScopePicker scope={scope} />
          {scope.options.length === 0 ? <InlineAlert tone="info" title={t("noScope")} /> : null}
          {delegations.isError ? <InlineAlert tone="warning" title={t("listFailed")} description={tError(financeErrorKey(delegations.error))} /> : null}
          {delegations.data ? (
            delegations.data.length === 0 ? (
              <EmptyState icon={UserRoundPlus} title={t("empty")} size="compact" />
            ) : (
              <ul className="flex flex-col gap-2" aria-label={t("list")}>
                {delegations.data.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2.5">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-xs font-bold text-fg">
                        <bdi>{row.delegatorName}</bdi> → <bdi>{row.delegate.name}</bdi>
                      </span>
                      <span className="text-xs text-fg-secondary">
                        <bdi>{chainLabel(row.workflowVersionId)}</bdi> · {format.day(row.validFrom.slice(0, 10))} – {format.day(row.expiresAt.slice(0, 10))}
                        {row.revoked ? ` · ${t("revoked")}` : ""}
                      </span>
                    </span>
                    {!row.revoked && writable ? (
                      <ConfirmDialog
                        title={t("revokeTitle")}
                        description={t("revokeBody")}
                        confirmLabel={t("revoke")}
                        cancelLabel={t("cancel")}
                        tone="destructive"
                        onConfirm={() => revoke.mutate(row.id, { onSuccess: () => toast({ title: t("revokedToast") }) })}
                        trigger={
                          <Button variant="ghost" size="sm" className="gap-1.5" disabled={revoke.isPending}>
                            <Icon icon={Trash2} size={14} />
                            {t("revoke")}
                          </Button>
                        }
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )
          ) : scope.options.length > 0 && !delegations.isError ? (
            <AccessLoading />
          ) : null}
          {revoke.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(revoke.error))} /> : null}
          {writable && scope.options.length > 0 ? (
            <form
              method="post"
              className="flex flex-col gap-3 rounded-card-sm bg-subtle px-3 py-3"
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <h3 className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("new")}</h3>
              <p className="text-xs text-fg-secondary">{t("rules")}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field invalid={touched && !delegate}>
                  <FieldLabel>{t("delegate")}</FieldLabel>
                  <Select value={delegate} onValueChange={setDelegate} placeholder={t("choosePerson")}>
                    {people.map((person) => (
                      <SelectItem key={person.accessId} value={person.accessId}>
                        {person.name || person.accessId.slice(0, 8)}
                      </SelectItem>
                    ))}
                  </Select>
                  {touched && !delegate ? <FieldError>{t("delegateRequired")}</FieldError> : null}
                </Field>
                <Field invalid={touched && !chainId}>
                  <FieldLabel>{t("chain")}</FieldLabel>
                  <Select value={chainId} onValueChange={setChainId} placeholder={t("chooseChain")}>
                    {published.map((chain) => (
                      <SelectItem key={chain.id} value={chain.id}>
                        {chain.title} · {tChains("version", { n: chain.version })}
                      </SelectItem>
                    ))}
                  </Select>
                  {touched && !chainId ? <FieldError>{t("chainRequired")}</FieldError> : null}
                </Field>
                <Field invalid={touched && windowProblem}>
                  <FieldLabel>{t("validFrom")}</FieldLabel>
                  <Input type="datetime-local" dir="ltr" value={from} onChange={(event) => setFrom(event.target.value)} />
                </Field>
                <Field invalid={touched && windowProblem}>
                  <FieldLabel>{t("expiresAt")}</FieldLabel>
                  <Input type="datetime-local" dir="ltr" value={until} onChange={(event) => setUntil(event.target.value)} />
                  {touched && windowProblem ? <FieldError>{t("windowProblem")}</FieldError> : null}
                </Field>
              </div>
              {create.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(create.error))} /> : null}
              <Button type="submit" className="gap-2 self-start" disabled={create.isPending}>
                <Icon icon={CalendarClock} size={16} />
                {t("create")}
              </Button>
            </form>
          ) : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("close")}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

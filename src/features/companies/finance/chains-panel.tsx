"use client";

import { Archive, ArrowDown, ArrowUp, CheckCircle2, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState, UnavailableState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import { RepositoryError } from "@/data/repositories";
import type { ApprovalPolicy, ApprovalPolicyTier, FinanceChain, FinanceKind, FinancePerson } from "@/data/company-domain";
import { useApprovalPolicies, useApproverCandidates, useCompanyMutation, useExpenseCategories, useFinanceChains } from "@/data/company-queries";
import { parseLocalizedNumber } from "@/lib/locale/digits";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { financeErrorKey } from "./finance-errors";
import { FinanceScopePicker, useFinanceScope } from "./finance-scope";

/*
 * Settings › Approval chains (CO-2). Chains are person-based: up to five sequential stages, each with a label, one
 * named person and an optional named alternate. A new version starts as a draft; publishing it applies it to new
 * requests only (open approvals keep the version they started with). Amount policies map an amount range (and
 * optionally a category) to one published chain: when a policy applies the server requires that chain, so nobody
 * can route around it. Every refusal shows the server's reason.
 */

type View = "chains" | "policies";
const KINDS: readonly FinanceKind[] = ["expense", "reimbursement", "budget"];
const MAX_STEPS = 5;

export function ChainsPanel() {
  const t = useTranslations("CompanyFinance.chains");
  const scope = useFinanceScope();
  const [view, setView] = useState<View>("chains");
  const [kind, setKind] = useState<FinanceKind>("expense");
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-fg-secondary">{t("intro")}</p>
      <FinanceScopePicker scope={scope} />
      {scope.options.length === 0 ? (
        <InlineAlert tone="info" title={t("noScope")} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Segmented<View>
              label={t("view.label")}
              value={view}
              onValueChange={setView}
              options={[
                { value: "chains", label: t("view.chains") },
                { value: "policies", label: t("view.policies") },
              ]}
            />
            <Segmented<FinanceKind>
              label={t("kind.label")}
              value={kind}
              onValueChange={setKind}
              options={KINDS.map((value) => ({ value, label: t(`kind.${value}`) }))}
            />
          </div>
          {view === "chains" ? <Chains departmentId={scope.departmentId} kind={kind} /> : <Policies departmentId={scope.departmentId} kind={kind} />}
        </>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: FinanceChain["status"] | ApprovalPolicy["status"] }) {
  const t = useTranslations("CompanyFinance.chains.status");
  return (
    <span
      className={cn(
        "rounded-pill px-2.5 py-1 text-xs font-bold",
        status === "published" ? "bg-success-soft text-success-text" : status === "draft" ? "bg-warning-soft text-warning-text" : "bg-subtle text-fg-secondary",
      )}
    >
      {t(status)}
    </span>
  );
}

/** The demo data models none of this; the live Backend does. Say so instead of showing a generic error. */
function unsupportedOr(error: unknown, retry: () => void) {
  if (error instanceof RepositoryError && error.code === "unsupported") return <UnsupportedNote />;
  return <ErrorState onRetry={retry} />;
}

function UnsupportedNote() {
  const t = useTranslations("CompanyFinance.chains.unsupported");
  return <UnavailableState title={t("title")} description={t("body")} titleAs="h2" />;
}

/* ── chains ── */

function Chains({ departmentId, kind }: { departmentId: string | null; kind: FinanceKind }) {
  const t = useTranslations("CompanyFinance.chains");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const chains = useFinanceChains(company.id, departmentId);
  const [editing, setEditing] = useState<{ chain: FinanceChain | null; from?: FinanceChain } | null>(null);
  const setState = useCompanyMutation(company.id, (repo, id, vars: { versionId: string; state: "published" | "archived" }) => repo.setFinanceChainState(id, departmentId, vars.versionId, vars.state));
  if (chains.isError) return unsupportedOr(chains.error, () => void chains.refetch());
  if (!chains.data) return <AccessLoading />;
  const rows = chains.data.filter((chain) => chain.kind === kind);
  const live = rows.filter((chain) => chain.status !== "archived");
  const archived = rows.filter((chain) => chain.status === "archived");
  const published = rows.find((chain) => chain.status === "published");
  return (
    <section aria-label={t(`kind.${kind}`)} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-fg">{published ? t("currentlyPublished", { version: published.version }) : t("nonePublished")}</p>
        {writable ? (
          <Button className="gap-2" onClick={() => setEditing({ chain: null, from: published })}>
            <Icon icon={Plus} size={16} />
            {t("newDraft")}
          </Button>
        ) : null}
      </div>
      {!published ? <InlineAlert tone="info" title={t("nonePublishedTitle")} description={t("nonePublishedBody")} /> : <p className="text-xs text-fg-secondary">{t("publishNote")}</p>}
      {setState.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(setState.error))} /> : null}
      {live.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} size="compact" />
      ) : (
        <ul className="flex flex-col gap-3">
          {live.map((chain) => (
            <ChainCard
              key={chain.id}
              chain={chain}
              busy={setState.isPending}
              writable={writable}
              onEdit={() => setEditing({ chain })}
              onPublish={() => setState.mutate({ versionId: chain.id, state: "published" }, { onSuccess: () => toast({ title: t("publishedToast", { version: chain.version }) }) })}
              onArchive={() => setState.mutate({ versionId: chain.id, state: "archived" }, { onSuccess: () => toast({ title: t("archivedToast", { version: chain.version }) }) })}
            />
          ))}
        </ul>
      )}
      {archived.length > 0 ? (
        <details className="rounded-row bg-subtle px-3 py-2">
          <summary className="cursor-pointer text-xs font-bold text-fg-secondary">{t("archivedCount", { n: archived.length })}</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {archived.map((chain) => (
              <ChainCard key={chain.id} chain={chain} busy writable={false} onEdit={() => undefined} onPublish={() => undefined} onArchive={() => undefined} />
            ))}
          </ul>
        </details>
      ) : null}
      {editing ? <ChainEditor departmentId={departmentId} kind={kind} chain={editing.chain} from={editing.from} onClose={() => setEditing(null)} /> : null}
    </section>
  );
}

function ChainCard({
  chain,
  busy,
  writable,
  onEdit,
  onPublish,
  onArchive,
}: {
  chain: FinanceChain;
  busy: boolean;
  writable: boolean;
  onEdit: () => void;
  onPublish: () => void;
  onArchive: () => void;
}) {
  const t = useTranslations("CompanyFinance.chains");
  return (
    <li className="flex flex-col gap-3 rounded-card-sm bg-surface px-4 py-4 shadow-island">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 truncate text-sm font-bold text-fg">
          <bdi>{chain.title}</bdi> · {t("version", { n: chain.version })}
        </h4>
        <StatusBadge status={chain.status} />
      </div>
      <ol className="flex flex-col gap-1.5" aria-label={t("stages")}>
        {chain.steps.map((step, index) => (
          <li key={step.id} className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-2">
            <span aria-hidden="true" className="inline-flex size-7 items-center justify-center rounded-full bg-subtle text-xs font-bold tabular text-fg">
              {index + 1}
            </span>
            <span className="flex min-w-0 flex-col">
              <bdi className="text-xs font-bold text-fg">{step.label}</bdi>
              <span className="text-xs text-fg-secondary">
                <bdi>{step.primary.name}</bdi>
                {step.alternate ? (
                  <>
                    {" · "}
                    {t("alternate")}: <bdi>{step.alternate.name}</bdi>
                  </>
                ) : null}
              </span>
            </span>
          </li>
        ))}
      </ol>
      {writable && chain.status !== "archived" ? (
        <div className="flex flex-wrap gap-2">
          {chain.status === "draft" ? (
            <>
              <Button variant="secondary" size="sm" className="gap-1.5" onClick={onEdit} disabled={busy}>
                <Icon icon={Pencil} size={14} />
                {t("edit")}
              </Button>
              <ConfirmDialog
                title={t("publishConfirmTitle", { n: chain.version })}
                description={t("publishConfirmBody")}
                confirmLabel={t("publish")}
                cancelLabel={t("cancel")}
                onConfirm={onPublish}
                trigger={
                  <Button size="sm" className="gap-1.5" disabled={busy}>
                    <Icon icon={Send} size={14} />
                    {t("publish")}
                  </Button>
                }
              />
            </>
          ) : null}
          {chain.status === "published" ? (
            <ConfirmDialog
              title={t("archiveConfirmTitle", { n: chain.version })}
              description={t("archiveConfirmBody")}
              confirmLabel={t("archive")}
              cancelLabel={t("cancel")}
              tone="destructive"
              onConfirm={onArchive}
              trigger={
                <Button variant="ghost" size="sm" className="gap-1.5" disabled={busy}>
                  <Icon icon={Archive} size={14} />
                  {t("archive")}
                </Button>
              }
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

interface DraftStep {
  label: string;
  primary: string;
  alternate: string;
}

function ChainEditor({ departmentId, kind, chain, from, onClose }: { departmentId: string | null; kind: FinanceKind; chain: FinanceChain | null; from?: FinanceChain; onClose: () => void }) {
  const t = useTranslations("CompanyFinance.chains.editor");
  const tError = useTranslations("CompanyFinance.errors");
  const tKind = useTranslations("CompanyFinance.chains.kind");
  const { company } = useCompany();
  const candidates = useApproverCandidates(company.id, departmentId);
  const source = chain ?? from ?? null;
  const [title, setTitle] = useState(source?.title ?? "");
  const [steps, setSteps] = useState<DraftStep[]>(
    source ? source.steps.map((step) => ({ label: step.label, primary: step.primary.accessId, alternate: step.alternate?.accessId ?? "" })) : [{ label: "", primary: "", alternate: "" }],
  );
  const [touched, setTouched] = useState(false);
  const save = useCompanyMutation(company.id, (repo, id, vars: { draftId?: string; title: string; steps: { label: string; primary: FinancePerson; alternate: FinancePerson | null }[] }) => repo.saveFinanceChain(id, departmentId, kind, vars));
  const people = candidates.data ?? [];
  const byId = (accessId: string) => people.find((person) => person.accessId === accessId);
  const update = (index: number, patch: Partial<DraftStep>) => setSteps((current) => current.map((step, at) => (at === index ? { ...step, ...patch } : step)));
  const move = (index: number, by: -1 | 1) =>
    setSteps((current) => {
      const next = [...current];
      const target = index + by;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  const invalidStep = (step: DraftStep) => !step.label.trim() || !step.primary || (step.alternate !== "" && step.alternate === step.primary);
  const named = steps.flatMap((step) => [step.primary, step.alternate].filter((value) => value !== ""));
  const repeated = new Set(named).size !== named.length;
  const valid = steps.length >= 1 && steps.every((step) => !invalidStep(step)) && !repeated;
  const submit = () => {
    setTouched(true);
    if (!valid) return;
    save.mutate(
      {
        draftId: chain?.id,
        title: title.trim() || tKind(kind),
        steps: steps.map((step) => ({ label: step.label.trim(), primary: byId(step.primary)!, alternate: step.alternate ? (byId(step.alternate) ?? null) : null })),
      },
      {
        onSuccess: () => {
          toast({ title: t("saved") });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={chain ? t("editTitle", { n: chain.version }) : t("newTitle")} description={t("description")} size="lg">
        <form
          method="post"
          className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pe-1"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Field>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" value={title} maxLength={300} placeholder={tKind(kind)} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          {candidates.isError ? <InlineAlert tone="warning" title={t("peopleFailed")} /> : null}
          {candidates.data && people.length === 0 ? <InlineAlert tone="warning" title={t("noPeopleTitle")} description={t("noPeople")} /> : null}
          <ol className="flex flex-col gap-3" aria-label={t("stages")}>
            {steps.map((step, index) => (
              <li key={index} className="flex flex-col gap-3 rounded-card-sm bg-subtle px-3 py-3">
                <div className="flex items-center gap-2">
                  <span className="inline-flex size-7 items-center justify-center rounded-full bg-surface text-xs font-bold tabular text-fg">{index + 1}</span>
                  <p className="flex-1 text-xs font-bold text-fg-secondary">{t("stage", { n: index + 1 })}</p>
                  <IconButton icon={ArrowUp} size="sm" variant="ghost" label={t("moveUp", { n: index + 1 })} disabled={index === 0} onClick={() => move(index, -1)} />
                  <IconButton icon={ArrowDown} size="sm" variant="ghost" label={t("moveDown", { n: index + 1 })} disabled={index === steps.length - 1} onClick={() => move(index, 1)} />
                  <IconButton icon={Trash2} size="sm" variant="ghost" label={t("removeStage", { n: index + 1 })} disabled={steps.length === 1} onClick={() => setSteps((current) => current.filter((_, at) => at !== index))} />
                </div>
                <Field invalid={touched && !step.label.trim()}>
                  <FieldLabel>{t("stageLabel")}</FieldLabel>
                  <Input dir="auto" value={step.label} maxLength={100} onChange={(event) => update(index, { label: event.target.value })} />
                  {touched && !step.label.trim() ? <FieldError>{t("labelRequired")}</FieldError> : null}
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field invalid={touched && !step.primary}>
                    <FieldLabel>{t("primary")}</FieldLabel>
                    <Select value={step.primary} onValueChange={(value) => update(index, { primary: value })} placeholder={t("choosePerson")}>
                      {people.map((person) => (
                        <SelectItem key={person.accessId} value={person.accessId}>
                          {person.name || person.accessId.slice(0, 8)}
                        </SelectItem>
                      ))}
                    </Select>
                    {touched && !step.primary ? <FieldError>{t("primaryRequired")}</FieldError> : null}
                  </Field>
                  <Field invalid={touched && step.alternate !== "" && step.alternate === step.primary}>
                    <FieldLabel>{t("alternateOptional")}</FieldLabel>
                    <Select value={step.alternate || "none"} onValueChange={(value) => update(index, { alternate: value === "none" ? "" : value })}>
                      <SelectItem value="none">{t("noAlternate")}</SelectItem>
                      {people.map((person) => (
                        <SelectItem key={person.accessId} value={person.accessId}>
                          {person.name || person.accessId.slice(0, 8)}
                        </SelectItem>
                      ))}
                    </Select>
                    {touched && step.alternate !== "" && step.alternate === step.primary ? <FieldError>{t("alternateDiffers")}</FieldError> : null}
                  </Field>
                </div>
              </li>
            ))}
          </ol>
          {steps.length < MAX_STEPS ? (
            <Button type="button" variant="secondary" className="gap-2 self-start" onClick={() => setSteps((current) => [...current, { label: "", primary: "", alternate: "" }])}>
              <Icon icon={Plus} size={16} />
              {t("addStage")}
            </Button>
          ) : (
            <p className="text-xs text-fg-secondary">{t("maxStages", { n: MAX_STEPS })}</p>
          )}
          <p className="text-xs text-fg-secondary">{t("rules")}</p>
          {touched && repeated ? <InlineAlert tone="danger" title={t("distinctPeople")} /> : null}
          {save.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(save.error))} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {t("saveDraft")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── amount policies ── */

function Policies({ departmentId, kind }: { departmentId: string | null; kind: FinanceKind }) {
  const t = useTranslations("CompanyFinance.policies");
  const tError = useTranslations("CompanyFinance.errors");
  const tChains = useTranslations("CompanyFinance.chains");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const writable = useCompanyWritable();
  const policies = useApprovalPolicies(company.id, departmentId);
  const chains = useFinanceChains(company.id, departmentId);
  const categories = useExpenseCategories(company.id, departmentId);
  const [creating, setCreating] = useState(false);
  const setState = useCompanyMutation(company.id, (repo, id, vars: { policyId: string; state: "published" | "archived" }) => repo.setApprovalPolicyState(id, departmentId, vars.policyId, vars.state));
  if (policies.isError) return unsupportedOr(policies.error, () => void policies.refetch());
  // The policy tiers point at chains: without the chain list they cannot be shown or created, so say so instead of waiting forever.
  if (chains.isError) return unsupportedOr(chains.error, () => void chains.refetch());
  if (!policies.data || !chains.data) return <AccessLoading />;
  const rows = policies.data.filter((policy) => policy.kind === kind);
  const chainLabel = (versionId: string) => {
    const chain = chains.data.find((entry) => entry.id === versionId);
    return chain ? `${chain.title} · ${tChains("version", { n: chain.version })}` : t("unknownChain");
  };
  const categoryLabel = (categoryId: string | null) => (categoryId ? (categories.data?.find((entry) => entry.id === categoryId)?.title ?? t("unknownCategory")) : t("anyCategory"));
  const published = chains.data.some((chain) => chain.kind === kind && chain.status === "published");
  return (
    <section aria-label={tChains(`kind.${kind}`)} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-prose text-xs text-fg-secondary">{t("hint")}</p>
        {writable ? (
          <Button className="gap-2" onClick={() => setCreating(true)} disabled={!published}>
            <Icon icon={Plus} size={16} />
            {t("new")}
          </Button>
        ) : null}
      </div>
      {!published ? <InlineAlert tone="info" title={t("needsChainTitle")} description={t("needsChain")} /> : null}
      {setState.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(setState.error))} /> : null}
      {rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} size="compact" />
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((policy) => (
            <li key={policy.id} className="flex flex-col gap-3 rounded-card-sm bg-surface px-4 py-4 shadow-island">
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm font-bold text-fg">
                  {t("from", { date: format.day(policy.effectiveFrom.slice(0, 10)) })}
                  {policy.effectiveUntil ? ` · ${t("until", { date: format.day(policy.effectiveUntil.slice(0, 10)) })}` : ""}
                </p>
                <StatusBadge status={policy.status} />
              </div>
              <ul className="flex flex-col gap-1.5" aria-label={t("tiers")}>
                {policy.tiers.map((tier, index) => (
                  <li key={index} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-row bg-subtle px-3 py-2 text-xs">
                    <span className="font-bold tabular text-fg">{tier.maximum === null ? t("fromAmount", { min: format.money(tier.minimum) }) : t("range", { min: format.money(tier.minimum), max: format.money(tier.maximum) })}</span>
                    <span className="text-fg-secondary">{categoryLabel(tier.categoryId)}</span>
                    <span className="text-fg-secondary">
                      → <bdi>{chainLabel(tier.workflowVersionId)}</bdi>
                    </span>
                    {tier.escalateAfterHours !== null ? <span className="text-fg-secondary">{t("escalateAfter", { n: format.number(tier.escalateAfterHours) })}</span> : null}
                  </li>
                ))}
              </ul>
              {writable ? (
                <div className="flex flex-wrap gap-2">
                  {policy.status === "draft" ? (
                    <Button size="sm" className="gap-1.5" disabled={setState.isPending} onClick={() => setState.mutate({ policyId: policy.id, state: "published" }, { onSuccess: () => toast({ title: t("publishedToast") }) })}>
                      <Icon icon={CheckCircle2} size={14} />
                      {t("publish")}
                    </Button>
                  ) : null}
                  {policy.status === "published" ? (
                    <ConfirmDialog
                      title={t("archiveTitle")}
                      description={t("archiveBody")}
                      confirmLabel={t("archive")}
                      cancelLabel={t("cancel")}
                      tone="destructive"
                      onConfirm={() => setState.mutate({ policyId: policy.id, state: "archived" }, { onSuccess: () => toast({ title: t("archivedToast") }) })}
                      trigger={
                        <Button variant="ghost" size="sm" className="gap-1.5" disabled={setState.isPending}>
                          <Icon icon={Archive} size={14} />
                          {t("archive")}
                        </Button>
                      }
                    />
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {creating ? <PolicyEditor departmentId={departmentId} kind={kind} onClose={() => setCreating(false)} /> : null}
    </section>
  );
}

interface DraftTier {
  minimum: string;
  maximum: string;
  categoryId: string;
  workflowVersionId: string;
  hours: string;
}

function PolicyEditor({ departmentId, kind, onClose }: { departmentId: string | null; kind: FinanceKind; onClose: () => void }) {
  const t = useTranslations("CompanyFinance.policies.editor");
  const tError = useTranslations("CompanyFinance.errors");
  const tChains = useTranslations("CompanyFinance.chains");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const chains = useFinanceChains(company.id, departmentId);
  const categories = useExpenseCategories(company.id, departmentId);
  const published = (chains.data ?? []).filter((chain) => chain.kind === kind && chain.status === "published");
  const chainsFailed = chains.isError;
  const [from, setFrom] = useState(getPlannerToday());
  const [until, setUntil] = useState("");
  const [tiers, setTiers] = useState<DraftTier[]>([{ minimum: "0", maximum: "", categoryId: "", workflowVersionId: published[0]?.id ?? "", hours: "" }]);
  const [touched, setTouched] = useState(false);
  const create = useCompanyMutation(company.id, (repo, id, input: { effectiveFrom: string; effectiveUntil: string | null; tiers: ApprovalPolicyTier[] }) => repo.createApprovalPolicy(id, departmentId, kind, input));
  const number = (text: string) => (text.trim() === "" ? null : parseLocalizedNumber(text.replace(/[\s٬,]/g, "")));
  const parsed = tiers.map((tier) => ({ min: number(tier.minimum), max: number(tier.maximum), hours: number(tier.hours) }));
  const tierProblem = (index: number) => {
    const tier = tiers[index]!;
    const value = parsed[index]!;
    return value.min === null || value.min < 0 || (tier.maximum.trim() !== "" && (value.max === null || value.max <= value.min)) || (tier.hours.trim() !== "" && (value.hours === null || value.hours < 1)) || !tier.workflowVersionId;
  };
  const dateProblem = !from || (until !== "" && until <= from);
  // Escalation moves a stage to its named alternate, so every stage of the chosen chain needs one.
  const needsAlternate = (index: number) => tiers[index]!.hours.trim() !== "" && !!chains.data?.find((chain) => chain.id === tiers[index]!.workflowVersionId)?.steps.some((step) => !step.alternate);
  const valid = tiers.length > 0 && tiers.every((_, index) => !tierProblem(index) && !needsAlternate(index)) && !dateProblem;
  const patch = (index: number, change: Partial<DraftTier>) => setTiers((current) => current.map((tier, at) => (at === index ? { ...tier, ...change } : tier)));
  const submit = () => {
    setTouched(true);
    if (!valid) return;
    create.mutate(
      {
        effectiveFrom: new Date(`${from}T00:00:00`).toISOString(),
        effectiveUntil: until ? new Date(`${until}T00:00:00`).toISOString() : null,
        tiers: tiers.map((tier, index) => ({
          minimum: parsed[index]!.min!,
          maximum: tier.maximum.trim() === "" ? null : parsed[index]!.max,
          categoryId: tier.categoryId || null,
          workflowVersionId: tier.workflowVersionId,
          escalateAfterHours: tier.hours.trim() === "" ? null : parsed[index]!.hours,
        })),
      },
      {
        onSuccess: () => {
          toast({ title: t("saved") });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")} size="lg">
        <form
          method="post"
          className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pe-1"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field invalid={touched && dateProblem}>
              <FieldLabel>{t("effectiveFrom")}</FieldLabel>
              <Input type="date" dir="ltr" value={from} onChange={(event) => setFrom(event.target.value)} />
            </Field>
            <Field invalid={touched && dateProblem}>
              <FieldLabel>{t("effectiveUntil")}</FieldLabel>
              <Input type="date" dir="ltr" value={until} onChange={(event) => setUntil(event.target.value)} />
              {touched && dateProblem ? <FieldError>{t("dateProblem")}</FieldError> : null}
            </Field>
          </div>
          {chainsFailed ? <InlineAlert tone="danger" title={t("chainsFailed")} /> : null}
          <ol className="flex flex-col gap-3" aria-label={t("tiers")}>
            {tiers.map((tier, index) => (
              <li key={index} className="flex flex-col gap-3 rounded-card-sm bg-subtle px-3 py-3">
                <div className="flex items-center gap-2">
                  <p className="flex-1 text-xs font-bold text-fg-secondary">{t("tier", { n: index + 1 })}</p>
                  <IconButton icon={Trash2} size="sm" variant="ghost" label={t("removeTier", { n: index + 1 })} disabled={tiers.length === 1} onClick={() => setTiers((current) => current.filter((_, at) => at !== index))} />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field invalid={touched && tierProblem(index)}>
                    <FieldLabel>{t("minimum", { unit: format.unit })}</FieldLabel>
                    <Input dir="ltr" inputMode="numeric" className="tabular" value={tier.minimum} onChange={(event) => patch(index, { minimum: event.target.value })} />
                  </Field>
                  <Field invalid={touched && tierProblem(index)}>
                    <FieldLabel>{t("maximum", { unit: format.unit })}</FieldLabel>
                    <Input dir="ltr" inputMode="numeric" className="tabular" placeholder={t("noMaximum")} value={tier.maximum} onChange={(event) => patch(index, { maximum: event.target.value })} />
                  </Field>
                  <Field>
                    <FieldLabel>{t("category")}</FieldLabel>
                    <Select value={tier.categoryId || "any"} onValueChange={(value) => patch(index, { categoryId: value === "any" ? "" : value })}>
                      <SelectItem value="any">{t("anyCategory")}</SelectItem>
                      {(categories.data ?? [])
                        .filter((category) => !category.archived)
                        .map((category) => (
                          <SelectItem key={category.id} value={category.id}>
                            {category.title}
                          </SelectItem>
                        ))}
                    </Select>
                  </Field>
                  <Field invalid={touched && !tier.workflowVersionId}>
                    <FieldLabel>{t("chain")}</FieldLabel>
                    <Select value={tier.workflowVersionId} onValueChange={(value) => patch(index, { workflowVersionId: value })} placeholder={t("chooseChain")}>
                      {published.map((chain) => (
                        <SelectItem key={chain.id} value={chain.id}>
                          {chain.title} · {tChains("version", { n: chain.version })}
                        </SelectItem>
                      ))}
                    </Select>
                  </Field>
                  <Field invalid={touched && tier.hours.trim() !== "" && (parsed[index]!.hours === null || parsed[index]!.hours! < 1)}>
                    <FieldLabel>{t("escalateHours")}</FieldLabel>
                    <Input dir="ltr" inputMode="numeric" className="tabular" placeholder={t("never")} value={tier.hours} onChange={(event) => patch(index, { hours: event.target.value })} />
                  </Field>
                </div>
                {touched && tierProblem(index) ? <p className="text-xs font-semibold text-danger-text">{t("tierProblem")}</p> : null}
                {touched && needsAlternate(index) ? <p className="text-xs font-semibold text-danger-text">{tError("escalation-needs-alternate")}</p> : null}
              </li>
            ))}
          </ol>
          <Button
            type="button"
            variant="secondary"
            className="gap-2 self-start"
            onClick={() => setTiers((current) => [...current, { minimum: "", maximum: "", categoryId: "", workflowVersionId: published[0]?.id ?? "", hours: "" }])}
          >
            <Icon icon={Plus} size={16} />
            {t("addTier")}
          </Button>
          <p className="text-xs text-fg-secondary">{t("rules")}</p>
          {create.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(create.error))} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

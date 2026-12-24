"use client";

import { LockKeyhole, Plus, Zap } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { ErrorState, UnavailableState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useAnnounceDeletion } from "@/features/recovery/use-announce-deletion";
import { useIsDesktop } from "@/components/ui/use-is-desktop";
import { isLiveApi } from "@/api/runtime";
import type { CompanyCurrency, CompanyGrantKind, CompanySettings, PolicyLevel } from "@/data/company-domain";
import { useCompanyMutation, useCompanySettings, useStaff } from "@/data/company-queries";
import { RepositoryError } from "@/data/repositories";
import { FolderTabsCard } from "@/design-system/surfaces/folder-tabs-card";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { AccessPanel } from "./access-panel";
import { VisibilityPanel } from "./visibility-panel";
import { ChainsPanel } from "../finance/chains-panel";
import { FinanceSetup } from "../finance/finance-setup";
import { CompanyPageHeader } from "../company-page-header";
import { useCompanyFormat } from "../format";
import { useCompanyLabels } from "../labels";

/*
 * CO-14 · Company settings (/companies/[id]/settings?tab=general · policies ·
 * chains · roles · lifecycle), FolderTabs. General: name, legal name,
 * currency (locked after the first approved expense), fiscal year start.
 * Policies: Mandatory / Default / Optional per policy (mandatory security
 * can never be relaxed). Visibility (P06-D): the context read policy the server stores
 * (structure / directory read rules per role) and the caller's own read access.
 * Access (P06-D): access inventory, access reviews and the security audit.
 * Approval chains: sequential steps per subject with
 * amount conditions and escalation, draft → publish (new requests only).
 * Roles & access: roles + special grants (Finance / HR / Security reviewer —
 * explicit, time-limited, not roles). Lifecycle (Owner): archive, delete
 * with retention holds (no ownership transfer, GD-03). Policies and the chain editor are read-only on phones.
 */

type Tab = "general" | "policies" | "visibility" | "finance" | "chains" | "roles" | "access" | "lifecycle";
const TABS: readonly Tab[] = ["general", "policies", "visibility", "finance", "chains", "roles", "access", "lifecycle"];
const CURRENCIES: readonly CompanyCurrency[] = ["toman", "rial", "usd", "eur"];
const GRANTS: readonly CompanyGrantKind[] = ["finance", "hr", "security"];

export function CompanySettingsScreen() {
  const t = useTranslations("Company.settings");
  const tGovernance = useTranslations("CompanyGovernance.tabs");
  const { company, capabilities } = useCompany();
  const settings = useCompanySettings(company.id, capabilities.openSettings);
  /** Dept Managers: only the departmental finance and approval-chain tabs (no general Company Settings). */
  const financeOnly = !capabilities.openSettings && capabilities.manageFinanceSettings;
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const raw = params.get("tab");
  const tab: Tab = financeOnly ? (raw === "chains" ? "chains" : "finance") : TABS.includes(raw as Tab) ? (raw as Tab) : "general";
  const setTab = (next: string) => {
    const search = new URLSearchParams(params.toString());
    search.set("tab", next);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };

  const header = (
    <CompanyPageHeader
      module="settings"
      title={t("title")}
      actions={
        isLiveApi() ? null : (
          <span className="inline-flex items-center gap-1.5 rounded-pill bg-warning-soft px-3 py-1.5 text-xs font-bold text-warning-text">
            <Icon icon={Zap} size={13} />
            {t("mock")}
          </span>
        )
      }
    />
  );

  if (financeOnly) {
    return (
      <>
        {header}
        <FolderTabsCard
          label={t("tabs.label")}
          value={tab}
          onValueChange={setTab}
          tabs={[
            { value: "finance", label: t("tabs.finance"), content: <FinanceSetup /> },
            { value: "chains", label: t("tabs.chains"), content: <ChainsPanel /> },
          ]}
        />
      </>
    );
  }
  if (!capabilities.openSettings) {
    return (
      <>
        {header}
        <UnavailableState title={t("noAccess.title")} description={t("noAccess.body")} titleAs="h2" />
      </>
    );
  }
  if (settings.isError) {
    return (
      <>
        {header}
        <ErrorState onRetry={() => void settings.refetch()} />
      </>
    );
  }
  // Only settings gate the page; the finance and chain tabs load and report their own state.
  if (!settings.data) {
    return (
      <>
        {header}
        <AccessLoading />
      </>
    );
  }
  const data = settings.data;
  return (
    <>
      {header}
      <FolderTabsCard
        label={t("tabs.label")}
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "general", label: t("tabs.general"), content: <General key={data.name} settings={data} /> },
          { value: "policies", label: t("tabs.policies"), count: data.policies.length, content: <Policies settings={data} /> },
          { value: "visibility", label: tGovernance("visibility"), content: <VisibilityPanel /> },
          { value: "finance", label: t("tabs.finance"), content: <FinanceSetup /> },
          { value: "chains", label: t("tabs.chains"), content: <ChainsPanel /> },
          { value: "roles", label: t("tabs.roles"), content: <Roles settings={data} /> },
          { value: "access", label: tGovernance("access"), content: <AccessPanel /> },
          { value: "lifecycle", label: t("tabs.lifecycle"), content: <Lifecycle settings={data} /> },
        ]}
      />
    </>
  );
}

function General({ settings }: { settings: CompanySettings }) {
  const t = useTranslations("Company.settings.general");
  const tCurrency = useTranslations("Company.currencyName");
  const tMonths = useTranslations("Company.months");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const [name, setName] = useState(settings.name);
  const [legalName, setLegalName] = useState(settings.legalName);
  const [currency, setCurrency] = useState(settings.currency);
  const [fiscal, setFiscal] = useState(settings.fiscalStartMonth === null ? "" : String(settings.fiscalStartMonth));
  const save = useCompanyMutation(company.id, (repo, id, vars: { name: string; legalName: string; currency: CompanyCurrency | null; fiscalStartMonth: number | null }) =>
    repo.updateGeneral(id, vars),
  );
  return (
    <form method="post"
      className="flex max-w-2xl flex-col gap-4 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        save.mutate({ name, legalName, currency, fiscalStartMonth: fiscal ? Number(fiscal) : null }, { onSuccess: () => toast({ title: t("saved") }) });
      }}
    >
      <Field invalid={!name.trim()}>
        <FieldLabel>{t("name")}</FieldLabel>
        <Input dir="auto" value={name} disabled={!writable} onChange={(event) => setName(event.target.value)} />
        {!name.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
      </Field>
      <Field>
        <FieldLabel>{t("legalName")}</FieldLabel>
        <Input dir="auto" value={legalName} disabled={!writable} onChange={(event) => setLegalName(event.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel>{t("currency")}</FieldLabel>
          <Select value={currency ?? ""} disabled={!writable || settings.currencyLocked} onValueChange={(value) => setCurrency(value as CompanyCurrency)}>
            {CURRENCIES.map((value) => (
              <SelectItem key={value} value={value}>
                {tCurrency(value)}
              </SelectItem>
            ))}
          </Select>
          <FieldDescription>
            {settings.currencyLocked ? (
              <span className="inline-flex items-center gap-1">
                <Icon icon={LockKeyhole} size={12} />
                {t("currencyLocked")}
              </span>
            ) : (
              t("currencyOpen")
            )}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t("fiscal")}</FieldLabel>
          <Select value={fiscal} disabled={!writable} onValueChange={setFiscal}>
            {[1, 4, 7, 10].map((month) => (
              <SelectItem key={month} value={String(month)}>
                {t("fiscalDay", { month: tMonths(String(month) as "1") })}
              </SelectItem>
            ))}
          </Select>
        </Field>
      </div>
      {save.isError ? <InlineAlert tone="danger" title={t("failed")} /> : null}
      {writable ? (
        <Button type="submit" className="self-start" disabled={save.isPending}>
          {t("save")}
        </Button>
      ) : null}
    </form>
  );
}

function Policies({ settings }: { settings: CompanySettings }) {
  const t = useTranslations("Company.settings.policies");
  const tLevel = useTranslations("Company.policy");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const desktop = useIsDesktop();
  const set = useCompanyMutation(company.id, (repo, id, vars: { policyId: string; level: PolicyLevel }) => repo.setPolicyLevel(id, vars.policyId, vars.level));
  const editable = writable && desktop;
  return (
    <div className="flex flex-col gap-2 p-1">
      <ul className="flex flex-col gap-2">
        {settings.policies.map((policy) => (
          <li key={policy.id} className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2.5">
            <div className="flex min-w-0 flex-1 flex-col">
              <bdi className="text-sm font-bold text-fg">{policy.name}</bdi>
              <span className="text-xs text-fg-secondary">
                <bdi>{policy.value}</bdi>
                {policy.security ? ` · ${t("security")}` : null}
              </span>
            </div>
            {editable ? (
              <Segmented<PolicyLevel>
                label={t("level", { policy: policy.name })}
                size="sm"
                value={policy.level}
                onValueChange={(level) =>
                  set.mutate(
                    { policyId: policy.id, level },
                    {
                      onSuccess: () => toast({ title: t("saved", { policy: policy.name, level: tLevel(level) }) }),
                      onError: (error) => {
                        if (error instanceof RepositoryError && error.code === "forbidden") toast({ title: t("securityLocked") });
                      },
                    },
                  )
                }
                options={(["mandatory", "default", "optional"] as const).map((level) => ({
                  value: level,
                  label: tLevel(level),
                }))}
              />
            ) : (
              <span className="rounded-pill bg-scope-soft px-2.5 py-1 text-xs font-bold text-scope-deep">{tLevel(policy.level)}</span>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-secondary">{desktop ? t("rule") : t("readOnlyPhone")}</p>
    </div>
  );
}

function Roles({ settings }: { settings: CompanySettings }) {
  const t = useTranslations("Company.settings.roles");
  const labels = useCompanyLabels();
  const { company } = useCompany();
  // Special grants are Owner-only (server rule); an Org Admin sees them read-only.
  const writable = useCompanyWritable() && company.role === "owner";
  const format = useCompanyFormat(company.currency);
  const staff = useStaff(company.id, "admin");
  const [adding, setAdding] = useState(false);
  const setGrant = useCompanyMutation(company.id, (repo, id, vars: { personId: string; kind: CompanyGrantKind; until: string | null; on: boolean }) =>
    repo.setGrant(id, vars.personId, vars.kind, vars.until, vars.on),
  );
  const counts = (["owner", "admin", "manager", "lead", "member", "viewer"] as const).map((role) => ({
    role,
    n: (staff.data ?? []).filter((person) => person.role === role).length,
  }));
  return (
    <div className="grid gap-4 p-1 lg:grid-cols-2">
      <section aria-labelledby="roles-title" className="flex flex-col gap-2">
        <h3 id="roles-title" className="text-sm font-bold text-fg">
          {t("roles")}
        </h3>
        <ul className="flex flex-col gap-1.5">
          {counts.map(({ role, n }) => (
            <li key={role} className="flex items-center justify-between rounded-row bg-subtle px-3 py-2 text-sm">
              <span className="font-semibold text-fg">{labels.role(role)}</span>
              <span className="text-xs text-fg-secondary">{t(`roleNote.${role}`)}</span>
              <span className="text-xs font-bold tabular text-fg">{format.number(n)}</span>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="grants-title" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 id="grants-title" className="text-sm font-bold text-fg">
            {t("grants")}
          </h3>
          {writable ? (
            <Button size="sm" variant="secondary" className="gap-1.5" onClick={() => setAdding(true)}>
              <Icon icon={Plus} size={14} />
              {t("addGrant")}
            </Button>
          ) : null}
        </div>
        <ul className="flex flex-col gap-1.5">
          {settings.grants.map((grant) => (
            <li key={`${grant.kind}-${grant.personId}`} className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2 text-sm">
              <span className="rounded-pill bg-scope-soft px-2.5 py-0.5 text-xs font-bold text-scope-deep">{t(`grant.${grant.kind}`)}</span>
              <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{grant.personName}</bdi>
              <span className="text-xs text-fg-secondary">{grant.until ? t("until", { date: format.day(grant.until) }) : t("noEnd")}</span>
              {writable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={setGrant.isPending}
                  onClick={() => setGrant.mutate({ personId: grant.personId, kind: grant.kind, until: null, on: false }, { onSuccess: () => toast({ title: t("revoked") }) })}
                >
                  {t("revoke")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-secondary">{t("grantsNote")}</p>
      </section>
      {adding ? (
        <GrantDialog
          people={(staff.data ?? []).map((person) => ({ id: person.id, name: person.name }))}
          onClose={() => setAdding(false)}
          onSave={(vars) =>
            setGrant.mutate(
              { ...vars, on: true },
              {
                onSuccess: () => {
                  toast({ title: t("granted") });
                  setAdding(false);
                },
              },
            )
          }
        />
      ) : null}
    </div>
  );
}

function GrantDialog({
  people,
  onClose,
  onSave,
}: {
  people: { id: string; name: string }[];
  onClose: () => void;
  onSave: (vars: { personId: string; kind: CompanyGrantKind; until: string | null }) => void;
}) {
  const t = useTranslations("Company.settings.roles");
  const [personId, setPersonId] = useState("");
  const [kind, setKind] = useState<CompanyGrantKind>("hr");
  const [until, setUntil] = useState("2026-12-31");
  const [touched, setTouched] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("addGrant")} description={t("grantsNote")}>
        <form method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!personId) return;
            onSave({ personId, kind, until: until || null });
          }}
        >
          <Field invalid={touched && !personId}>
            <FieldLabel>{t("person")}</FieldLabel>
            <Select value={personId} onValueChange={setPersonId} placeholder={t("choose")}>
              {people.map((person) => (
                <SelectItem key={person.id} value={person.id}>
                  {person.name}
                </SelectItem>
              ))}
            </Select>
            {touched && !personId ? <FieldError>{t("personRequired")}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel>{t("kind")}</FieldLabel>
            <Select value={kind} onValueChange={(value) => setKind(value as CompanyGrantKind)}>
              {GRANTS.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`grant.${value}`)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t("untilLabel")}</FieldLabel>
            <Input type="date" dir="ltr" value={until} onChange={(event) => setUntil(event.target.value)} />
            <FieldDescription>{t("untilHint")}</FieldDescription>
          </Field>
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit">{t("grantSubmit")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Lifecycle({ settings }: { settings: CompanySettings }) {
  const t = useTranslations("Company.settings.lifecycle");
  const { company, capabilities } = useCompany();
  const writable = useCompanyWritable();
  const announce = useAnnounceDeletion();
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const archive = useCompanyMutation(company.id, (repo, id) => repo.archive(id));
  const remove = useCompanyMutation(company.id, (repo, id, vars: { confirmName: string; password: string }) => repo.remove(id, vars.confirmName, vars.password));
  if (!capabilities.lifecycle) {
    return (
      <div className="p-1">
        <InlineAlert tone="info" title={t("ownerOnly")} description={t("ownerOnlyBody")} />
      </div>
    );
  }
  // GD-03 / FND-8: no ownership transfer in the Client; the Owner stays the Owner (Backend contract kept).
  return (
    <div className="flex max-w-2xl flex-col gap-5 p-1">
      <section aria-labelledby="archive-title" className="flex flex-col gap-2">
        <h3 id="archive-title" className="text-sm font-bold text-fg">
          {t("archive")}
        </h3>
        <p className="text-xs text-fg-secondary">{t("archiveNote")}</p>
        <Button variant="secondary" className="self-start" disabled={!writable} onClick={() => setArchiving(true)}>
          {t("archiveSubmit")}
        </Button>
      </section>
      {capabilities.dissolve ? (
      <section aria-labelledby="delete-title" className={cn("flex flex-col gap-3 rounded-row px-4 py-3 inset-ring inset-ring-danger/40")}>
        <h3 id="delete-title" className="text-sm font-bold text-danger-text">
          {t("delete")}
        </h3>
        <p className="text-xs text-fg-secondary">{settings.retentionYears === null ? t("deleteNoteNoPolicy") : t("deleteNote", { years: settings.retentionYears })}</p>
        <Button variant="destructive" className="self-start" disabled={!writable} onClick={() => setDeleting(true)}>
          {t("deleteSubmit")}
        </Button>
      </section>
      ) : null}
      {archiving ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => (open ? undefined : setArchiving(false))}
          title={t("archiveTitle", { company: company.name })}
          description={t("archiveNote")}
          confirmLabel={t("archiveSubmit")}
          onConfirm={async () => {
            await archive.mutateAsync();
            toast({ title: t("archived") });
            setArchiving(false);
          }}
        />
      ) : null}
      {deleting ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setDeleting(false))}>
          <DialogContent title={t("deleteTitle", { company: company.name })} description={settings.retentionYears === null ? t("deleteNoteNoPolicy") : t("deleteNote", { years: settings.retentionYears })}>
            <form method="post"
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                remove.mutate(
                  { confirmName, password: deletePassword },
                  {
                    onSuccess: () => void announce("COMPANY", company.id, t("deleted")),
                  },
                );
              }}
            >
              <Field>
                <FieldLabel>{t("typeName", { company: company.name })}</FieldLabel>
                <Input dir="auto" value={confirmName} onChange={(event) => setConfirmName(event.target.value)} />
              </Field>
              <Field invalid={remove.isError}>
                <FieldLabel>{t("password")}</FieldLabel>
                <Input type="password" autoComplete="current-password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} />
                {remove.isError ? <FieldError>{t("deleteFailed")}</FieldError> : null}
              </Field>
              <DialogFooter className="sheet-actions">
                <Button type="button" variant="secondary" onClick={() => setDeleting(false)}>
                  {t("cancel")}
                </Button>
                <Button type="submit" variant="destructive" disabled={confirmName.trim() !== company.name || remove.isPending}>
                  {t("deleteSubmit")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

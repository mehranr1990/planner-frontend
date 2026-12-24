"use client";

import { Check, LockKeyhole, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { ErrorState } from "@/components/feedback/state-views";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useIsDesktop } from "@/components/ui/use-is-desktop";
import {
  GOVERNANCE_ROLES,
  POLICY_KEYS,
  POLICY_MODES,
  missingOverride,
  type ContextPolicy,
  type GovernanceRole,
  type OrgChartNode,
  type PolicyKey,
  type PolicyMode,
  type PolicyRule,
} from "@/data/company-governance-repo";
import { useContextPolicy, useEffectiveReadPermissions, useSetContextPolicy } from "@/data/company-governance-queries";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { GovernanceContext } from "./governance-context";
import { governanceErrorKey, isGovernanceRefusal, lockoutRemoval, policyRemovals } from "./governance-support";

/*
 * P06-D · Settings › Visibility. A context policy is exactly what the server stores: at most two capability rules
 * (see the organisation structure, see the member directory), each with a mode and the roles allowed to read.
 * Publishing replaces this context's whole rule set and names the version it was loaded with, so someone else's
 * change is reported ("stale"), never overwritten. Owner / Org Admin publish; the editor is read-only on phones.
 * Under it, the caller's own effective read access in the chosen context.
 */

export function VisibilityPanel() {
  const t = useTranslations("CompanyGovernance.visibility");
  return (
    <div className="flex flex-col gap-4 p-1">
      <p className="max-w-3xl text-sm text-fg-secondary">{t("intro")}</p>
      <GovernanceContext label={t("context")}>
        {({ node, nodes }) => (
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
            <PolicySection node={node} nodes={nodes} />
            <ReadAccess node={node} />
          </div>
        )}
      </GovernanceContext>
    </div>
  );
}

/* ── Your read access in this context ── */

function ReadAccess({ node }: { node: OrgChartNode }) {
  const t = useTranslations("CompanyGovernance.visibility.access");
  const { company } = useCompany();
  const access = useEffectiveReadPermissions(company.id, node.scopeId);
  return (
    <section aria-labelledby="gov-read-access" className="flex flex-col gap-2 rounded-card-sm bg-subtle p-4">
      <h3 id="gov-read-access" className="text-sm font-bold text-fg">
        {t("title", { context: node.title })}
      </h3>
      {access.isError ? (
        <ErrorState variant="bare" description={t(`errors.${isGovernanceRefusal(access.error) ? "refused" : "failed"}`)} onRetry={() => void access.refetch()} />
      ) : !access.data ? (
        <AccessLoading />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {(
            [
              ["structure", access.data.structureRead],
              ["directory", access.data.directoryRead],
            ] as const
          ).map(([key, allowed]) => (
            <li key={key} className="flex items-center gap-2 text-sm">
              <Icon icon={allowed ? Check : X} size={15} className={allowed ? "text-success-text" : "text-fg-muted"} />
              <span className="min-w-0 flex-1 text-fg">{t(key)}</span>
              <span className="text-xs font-bold text-fg-secondary">{allowed ? t("yes") : t("no")}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-fg-muted">{t("note")}</p>
    </section>
  );
}

/* ── The policy: inherited layers (read-only) and this context's own rules ── */

function PolicySection({ node, nodes }: { node: OrgChartNode; nodes: OrgChartNode[] }) {
  const t = useTranslations("CompanyGovernance.visibility");
  const { company } = useCompany();
  const policy = useContextPolicy(company.id, node.scopeId);
  if (policy.isError) {
    return <ErrorState description={t(`policyErrors.${isGovernanceRefusal(policy.error) || governanceErrorKey(policy.error) === "notFound" ? "refused" : "failed"}`)} onRetry={() => void policy.refetch()} />;
  }
  if (!policy.data) return <AccessLoading />;
  return <PolicyView key={`${node.scopeId}:${policy.data.version}`} node={node} nodes={nodes} policy={policy.data} reload={() => void policy.refetch()} />;
}

const normalized = (rules: readonly PolicyRule[]) =>
  JSON.stringify(
    [...rules]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((rule) => [rule.key, rule.mode, GOVERNANCE_ROLES.filter((role) => rule.roles.includes(role)), rule.mode === "DEFAULT" && rule.overrideDefault]),
  );

interface Draft {
  on: boolean;
  mode: PolicyMode;
  roles: GovernanceRole[];
  override: boolean;
}

function PolicyView({ node, nodes, policy, reload }: { node: OrgChartNode; nodes: OrgChartNode[]; policy: ContextPolicy; reload: () => void }) {
  const t = useTranslations("CompanyGovernance.visibility");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const writable = useCompanyWritable();
  const desktop = useIsDesktop();
  const editable = writable && desktop;
  const own = policy.layers.at(-1)!;
  const ancestors = policy.layers.slice(0, -1);
  const [draft, setDraft] = useState<Record<PolicyKey, Draft>>(() => {
    const start = {} as Record<PolicyKey, Draft>;
    for (const key of POLICY_KEYS) {
      const rule = own.rules.find((item) => item.key === key);
      start[key] = { on: Boolean(rule), mode: rule?.mode ?? "MANDATORY", roles: rule ? [...rule.roles] : ["OWNER", "ORG_ADMIN"], override: rule?.overrideDefault ?? false };
    }
    return start;
  });
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const save = useSetContextPolicy(company.id);
  const title = (scopeId: string) => nodes.find((item) => item.scopeId === scopeId)?.title ?? "";

  const rules: PolicyRule[] = POLICY_KEYS.filter((key) => draft[key].on).map((key) => ({
    key,
    mode: draft[key].mode,
    roles: GOVERNANCE_ROLES.filter((role) => draft[key].roles.includes(role)),
    overrideDefault: draft[key].mode === "DEFAULT" && draft[key].override,
  }));
  const dirty = normalized(rules) !== normalized(own.rules);
  const needsOverride = missingOverride(ancestors, rules);
  const removals = policyRemovals(own.rules, rules);
  const lockout = lockoutRemoval(removals);
  const roleList = (roles: readonly GovernanceRole[]) => roles.map((role) => t(`roles.${role}`)).join(", ");
  /** One whole-set publish against the loaded version. A stale version reloads the current rules and says so; nothing is re-sent. */
  const publish = () =>
    save
      .mutateAsync({ scopeId: node.scopeId, expectedVersion: policy.version, rules })
      .then(() => toast({ title: t("saved") }))
      .catch((error: unknown) => {
        if (governanceErrorKey(error) === "stale") {
          toast({ title: t("staleReloaded"), tone: "danger" });
          reload();
        }
        setConfirming(false);
      });
  const patch = (key: PolicyKey, change: Partial<Draft>) => setDraft((current) => ({ ...current, [key]: { ...current[key], ...change } }));

  const errorKey = save.isError ? governanceErrorKey(save.error) : null;
  return (
    <section aria-labelledby="gov-policy" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="gov-policy" className="text-sm font-bold text-fg">
          {t("title", { context: node.title })}
        </h3>
        <span className="text-xs font-semibold text-fg-secondary">{t("version", { n: format.number(policy.version) })}</span>
      </div>

      {ancestors.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h4 className="text-xs font-bold text-fg-secondary">{t("inherited")}</h4>
          <ul className="flex flex-col gap-1.5">
            {ancestors.map((layer) => (
              <li key={layer.scopeId} className="rounded-row bg-subtle px-3 py-2 text-sm">
                <p className="flex items-center gap-1.5 font-bold text-fg">
                  <Icon icon={LockKeyhole} size={13} className="shrink-0 text-fg-muted" />
                  <bdi>{title(layer.scopeId) || t("unnamedContext")}</bdi>
                </p>
                <RuleSummary rules={layer.rules} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <h4 className="text-xs font-bold text-fg-secondary">{t("own")}</h4>
        {editable ? (
          <form
            method="post"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setTouched(true);
              if (!dirty || needsOverride) return;
              if (removals.length > 0) setConfirming(true);
              else void publish();
            }}
          >
            {POLICY_KEYS.map((key) => (
              <fieldset key={key} className="flex flex-col gap-2 rounded-row bg-subtle p-3">
                <legend className="sr-only">{t(`key.${key}`)}</legend>
                <Checkbox
                  label={t(`key.${key}`)}
                  description={t(`keyHint.${key}`)}
                  checked={draft[key].on}
                  onCheckedChange={(checked) => patch(key, { on: checked === true })}
                />
                {draft[key].on ? (
                  <div className="flex flex-col gap-2 ps-8">
                    <div className="flex flex-col gap-1 text-xs font-bold text-fg-secondary">
                      <span aria-hidden="true">{t("mode")}</span>
                      <Select value={draft[key].mode} onValueChange={(value) => patch(key, { mode: value as PolicyMode })} aria-label={t("modeFor", { rule: t(`key.${key}`) })} className="max-w-xs">
                        {POLICY_MODES.map((mode) => (
                          <SelectItem key={mode} value={mode}>
                            {t(`modes.${mode}`)}
                          </SelectItem>
                        ))}
                      </Select>
                    </div>
                    <div role="group" aria-label={t("rolesFor", { rule: t(`key.${key}`) })} className="grid gap-x-4 sm:grid-cols-2">
                      {GOVERNANCE_ROLES.map((role) => (
                        <Checkbox
                          key={role}
                          label={t(`roles.${role}`)}
                          checked={draft[key].roles.includes(role)}
                          onCheckedChange={(checked) => patch(key, { roles: checked === true ? [...draft[key].roles, role] : draft[key].roles.filter((item) => item !== role) })}
                        />
                      ))}
                    </div>
                    {draft[key].mode === "DEFAULT" && ancestors.some((layer) => layer.rules.some((rule) => rule.key === key && rule.mode === "DEFAULT")) ? (
                      <Checkbox
                        label={t("override")}
                        description={t("overrideHint")}
                        checked={draft[key].override}
                        invalid={touched && needsOverride === key}
                        onCheckedChange={(checked) => patch(key, { override: checked === true })}
                      />
                    ) : null}
                    {touched && needsOverride === key ? <p className="text-xs font-semibold text-danger-text">{tErr("override-required")}</p> : null}
                    {draft[key].mode !== "DEFAULT" || draft[key].roles.length === 0 ? <p className="text-xs text-fg-secondary">{t("ceilingHint")}</p> : null}
                  </div>
                ) : null}
              </fieldset>
            ))}
            <p className="text-xs text-fg-secondary">{t("modesNote")}</p>
            {errorKey ? (
              <InlineAlert
                tone="danger"
                title={t("failed")}
                description={tErr(errorKey)}
                action={errorKey === "stale" ? <InlineAlertAction onClick={() => { save.reset(); reload(); }}>{t("reload")}</InlineAlertAction> : undefined}
              />
            ) : null}
            <ConfirmDialog
              open={confirming}
              onOpenChange={setConfirming}
              tone="destructive"
              title={t("confirmTitle")}
              confirmLabel={t("confirmPublish")}
              cancelLabel={t("keepEditing")}
              description={
                <span className="flex flex-col gap-2">
                  <span>{t("confirmIntro")}</span>
                  {removals.map((removal) => (
                    <span key={removal.key} data-testid="policy-removal">
                      {t(`loses.${removal.key}`, { roles: roleList(removal.roles) })}
                      {removal.ruleRemoved ? ` ${t("ruleRemoved")}` : ""}
                    </span>
                  ))}
                  {lockout ? <strong className="text-danger-text">{t("lockout")}</strong> : null}
                </span>
              }
              onConfirm={publish}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!dirty || save.isPending}>
                {t("publish")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={!dirty || save.isPending}
                onClick={() => {
                  save.reset();
                  reload();
                }}
              >
                {t("discard")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="rounded-row bg-subtle px-3 py-2 text-sm">
            <RuleSummary rules={own.rules} />
            <p className={cn("text-xs text-fg-muted", own.rules.length > 0 && "mt-1")}>{writable ? t("readOnlyPhone") : t("readOnly")}</p>
          </div>
        )}
      </div>
    </section>
  );
}

function RuleSummary({ rules }: { rules: readonly PolicyRule[] }) {
  const t = useTranslations("CompanyGovernance.visibility");
  if (rules.length === 0) return <p className="text-xs text-fg-secondary">{t("noRules")}</p>;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-fg-secondary">
      {rules.map((rule) => (
        <li key={rule.key}>
          <span className="font-semibold text-fg">{t(`key.${rule.key}`)}</span>
          {" · "}
          {t(`modes.${rule.mode}`)}
          {rule.overrideDefault ? ` · ${t("overrides")}` : ""}
          {" · "}
          {rule.roles.length === 0 ? t("noRoles") : rule.roles.map((role) => t(`roles.${role}`)).join(", ")}
        </li>
      ))}
    </ul>
  );
}

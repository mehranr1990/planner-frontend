"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { REVIEW_REASON_MAX, type AccessInventory, type AccessMember, type OrgChartNode } from "@/data/company-governance-repo";
import { useAccessInventory, useAccessReviews, useCreateAccessReview, useRefreshInventory, useSecurityAudit } from "@/data/company-governance-queries";
import { companyKeys } from "@/data/company-queries";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { GovernanceContext } from "./governance-context";
import { governanceErrorKey, isGovernanceRefusal, memberLabel, useActionId } from "./governance-support";

/*
 * P06-D · Settings › Access: the access inventory, access reviews and the security audit of the company (Owner /
 * Org Admin; the server decides again on every call). The inventory is read only when someone asks for it, because
 * every read of it is itself recorded in the security audit. A review RETAINs or REVOKEs one member's extra access
 * in a context; REVOKE is confirmed first and says exactly what it removes.
 */

type Section = "inventory" | "reviews" | "audit";

export function AccessPanel() {
  const t = useTranslations("CompanyGovernance.access");
  const [section, setSection] = useState<Section>("inventory");
  return (
    <div className="flex flex-col gap-4 p-1">
      <p className="max-w-3xl text-sm text-fg-secondary">{t("intro")}</p>
      <Segmented<Section>
        label={t("sections")}
        value={section}
        onValueChange={setSection}
        size="sm"
        options={[
          { value: "inventory", label: t("inventory.tab") },
          { value: "reviews", label: t("reviews.tab") },
          { value: "audit", label: t("audit.tab") },
        ]}
      />
      <GovernanceContext label={t("context")} hidePicker={section === "audit"}>
        {({ node }) => (section === "inventory" ? <Inventory key={node.scopeId} node={node} /> : section === "reviews" ? <Reviews key={node.scopeId} node={node} /> : <AuditTrail />)}
      </GovernanceContext>
    </div>
  );
}

/* ── Inventory ── */

function Inventory({ node }: { node: OrgChartNode }) {
  const t = useTranslations("CompanyGovernance.access.inventory");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const [opened, setOpened] = useState(false);
  const [reviewing, setReviewing] = useState<AccessMember | null | "none">("none");
  const inventory = useAccessInventory(company.id, node.scopeId, opened);
  const refresh = useRefreshInventory(company.id);

  if (node.seated === false) return <InlineAlert tone="info" title={t("needsSeat.title")} description={t("needsSeat.body", { context: node.title })} />;
  if (!opened) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-card-sm bg-subtle p-4">
        <p className="text-sm text-fg-secondary">{t("audited")}</p>
        <Button onClick={() => setOpened(true)}>{t("show")}</Button>
      </div>
    );
  }
  if (inventory.isError) {
    return (
      <ErrorState
        description={tErr(isGovernanceRefusal(inventory.error) ? "forbidden" : governanceErrorKey(inventory.error))}
        onRetry={() => {
          void refresh(node.scopeId);
        }}
      />
    );
  }
  if (!inventory.data) return <AccessLoading />;
  const data = inventory.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-secondary">{t("recorded")}</p>
        <Button
          variant="secondary"
          size="sm"
          className="gap-1.5"
          disabled={inventory.isFetching}
          onClick={() => {
            void refresh(node.scopeId);
          }}
        >
          <Icon icon={RefreshCw} size={14} />
          {t("refresh")}
        </Button>
      </div>
      <InventoryLists data={data} canReview={writable} ownAccessId={node.meAccessId ?? null} onReview={setReviewing} />
      {reviewing !== "none" ? <ReviewDialog node={node} inventory={data} initial={reviewing} onClose={() => setReviewing("none")} /> : null}
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const t = useTranslations("CompanyGovernance.access.inventory");
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="text-sm font-bold text-fg">
        {title} <span className="text-xs font-semibold text-fg-muted">{count}</span>
      </h4>
      {count === 0 ? <p className="rounded-row bg-subtle px-3 py-2 text-xs text-fg-secondary">{t("none")}</p> : <ul className="flex flex-col gap-1.5">{children}</ul>}
    </section>
  );
}

function InventoryLists({ data, canReview, ownAccessId, onReview }: { data: AccessInventory; canReview: boolean; ownAccessId: string | null; onReview: (member: AccessMember) => void }) {
  const t = useTranslations("CompanyGovernance.access.inventory");
  const tAccess = useTranslations("CompanyGovernance.access");
  const tRoles = useTranslations("CompanyGovernance.visibility.roles");
  const tKey = useTranslations("CompanyGovernance.visibility.key");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const who = (member: Pick<AccessMember, "name" | "accessId">) => memberLabel(member, (suffix: string) => tAccess("unnamed", { suffix }));
  const row = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-row bg-subtle px-3 py-2 text-sm";
  const state = (revoked: boolean, active = true) => (revoked ? t("revoked") : active ? t("active") : t("expired"));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Group title={t("members")} count={data.members.length}>
        {data.members.map((entry) => (
          <li key={`${entry.accessId}:${entry.generation}`} className={row}>
            <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{who(entry)}</bdi>
            <span className="text-xs text-fg-secondary">{tRoles(entry.role as "OWNER")}</span>
            {canReview && entry.accessId === ownAccessId ? (
              <span className="text-xs text-fg-muted">{t("ownSeat")}</span>
            ) : canReview ? (
              <Button size="sm" variant="ghost" onClick={() => onReview(entry)}>
                {t("review")}
              </Button>
            ) : null}
          </li>
        ))}
      </Group>
      <Group title={t("roles")} count={data.roles.length}>
        {data.roles.map((role) => (
          <li key={role.id} className={row}>
            <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{role.title}</bdi>
            <span className="text-xs text-fg-secondary">{role.capabilities.length ? role.capabilities.map((key) => tKey(key)).join(", ") : t("noCapabilities")}</span>
            {role.archived ? <span className="text-xs font-bold text-fg-muted">{t("archived")}</span> : null}
          </li>
        ))}
      </Group>
      <Group title={t("assignments")} count={data.assignments.length}>
        {data.assignments.map((entry) => (
          <li key={entry.id} className={row}>
            <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{who(entry.member)}</bdi>
            <span className="text-xs text-fg-secondary">{entry.roleTitle ? <bdi>{entry.roleTitle}</bdi> : t("unknownRole")}</span>
            <span className={cn("text-xs font-bold", entry.revoked ? "text-fg-muted" : "text-fg")}>{state(entry.revoked)}</span>
          </li>
        ))}
      </Group>
      <Group title={t("temporary")} count={data.temporary.length}>
        {data.temporary.map((entry) => (
          <li key={entry.id} className={row}>
            <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{who(entry.member)}</bdi>
            <span className="text-xs text-fg-secondary">{entry.capabilities.map((key) => tKey(key)).join(", ")}</span>
            <span className="text-xs text-fg-secondary">{t("window", { from: format.day(entry.validFrom), to: format.day(entry.expiresAt) })}</span>
            <span className={cn("text-xs font-bold", entry.revoked || !entry.active ? "text-fg-muted" : "text-fg")}>{state(entry.revoked, entry.active)}</span>
          </li>
        ))}
      </Group>
      <Group title={t("delegations")} count={data.delegations.length}>
        {data.delegations.map((entry) => (
          <li key={entry.id} className={row}>
            <span className="min-w-0 flex-1 basis-40 text-fg">
              <bdi className="font-semibold">{who(entry.delegator)}</bdi> {t("delegatesTo")} <bdi className="font-semibold">{who(entry.delegate)}</bdi>
            </span>
            <span className="text-xs text-fg-secondary">{t("window", { from: format.day(entry.validFrom), to: format.day(entry.expiresAt) })}</span>
            <span className={cn("text-xs font-bold", entry.revoked ? "text-fg-muted" : "text-fg")}>{state(entry.revoked)}</span>
          </li>
        ))}
      </Group>
    </div>
  );
}

/* ── Reviews ── */

function Reviews({ node }: { node: OrgChartNode }) {
  const t = useTranslations("CompanyGovernance.access.reviews");
  const tAccess = useTranslations("CompanyGovernance.access");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const format = useCompanyFormat(company.currency);
  const client = useQueryClient();
  const reviews = useAccessReviews(company.id, node.scopeId, node.seated !== false);
  const [creating, setCreating] = useState(false);
  const restart = () => void client.resetQueries({ queryKey: companyKeys.item(company.id, "gov", "reviews", node.scopeId) });

  if (node.seated === false) return <InlineAlert tone="info" title={tAccess("inventory.needsSeat.title")} description={tAccess("inventory.needsSeat.body", { context: node.title })} />;
  const rows = reviews.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-xs text-fg-secondary">{t("note")}</p>
        {writable ? (
          <Button size="sm" className="gap-1.5" onClick={() => setCreating(true)}>
            <Icon icon={Plus} size={14} />
            {t("new")}
          </Button>
        ) : null}
      </div>
      {reviews.isError ? (
        <ErrorState description={tErr(isGovernanceRefusal(reviews.error) ? "forbidden" : governanceErrorKey(reviews.error))} onRetry={restart} />
      ) : !reviews.data ? (
        <AccessLoading />
      ) : rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} />
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={t("list")}>
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-row bg-subtle px-3 py-2 text-sm">
              <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{memberLabel(row.member, (suffix: string) => tAccess("unnamed", { suffix }))}</bdi>
              <span className={cn("rounded-pill px-2.5 py-0.5 text-xs font-bold", row.decision === "REVOKE" ? "bg-danger-soft text-danger-text" : "bg-scope-soft text-scope-deep")}>
                {t(`decision.${row.decision}`)}
              </span>
              <span className="text-xs text-fg-secondary">{format.day(row.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
      {reviews.hasNextPage ? (
        <Button variant="secondary" size="sm" className="self-start" disabled={reviews.isFetchingNextPage} onClick={() => void reviews.fetchNextPage()}>
          {t("more")}
        </Button>
      ) : null}
      {creating ? <NewReview node={node} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/** The new-review dialog of the Reviews list: it reads the inventory (an audited read) to pick the member and its seat. */
function NewReview({ node, onClose }: { node: OrgChartNode; onClose: () => void }) {
  const t = useTranslations("CompanyGovernance.access.review");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const inventory = useAccessInventory(company.id, node.scopeId, true);
  const refresh = useRefreshInventory(company.id);
  if (inventory.data) return <ReviewDialog node={node} inventory={inventory.data} initial={null} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title", { context: node.title })}>
        {inventory.isError ? (
          <ErrorState variant="bare" description={tErr(isGovernanceRefusal(inventory.error) ? "forbidden" : governanceErrorKey(inventory.error))} onRetry={() => void refresh(node.scopeId)} />
        ) : (
          <AccessLoading />
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReviewDialog({ node, inventory, initial, onClose }: { node: OrgChartNode; inventory: AccessInventory; initial: AccessMember | null; onClose: () => void }) {
  const t = useTranslations("CompanyGovernance.access.review");
  const tAccess = useTranslations("CompanyGovernance.access");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const create = useCreateAccessReview(company.id);
  const refresh = useRefreshInventory(company.id);
  const [accessId, setAccessId] = useState(initial?.accessId ?? "");
  const [decision, setDecision] = useState<"RETAIN" | "REVOKE">("RETAIN");
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // An administrator cannot review their own access: the caller is never a choice (the server refuses it).
  const own = node.meAccessId ?? null;
  const reviewable = inventory.members.filter((entry) => entry.accessId !== own);
  const callerListed = reviewable.length !== inventory.members.length;
  const picked = reviewable.find((entry) => entry.accessId === accessId);
  const actionId = useActionId(`${node.scopeId}|${accessId}|${picked?.generation}|${decision}|${reason.trim()}`);
  const reasonMissing = !reason.trim();

  const send = async () => {
    if (!picked) return;
    setFailure(null);
    try {
      await create.mutateAsync({ scopeId: node.scopeId, input: { actionId: actionId(), member: { accessId: picked.accessId, generation: picked.generation }, decision, reason: reason.trim() } });
      toast({ title: t(decision === "REVOKE" ? "revoked" : "retained") });
      onClose();
    } catch (error) {
      const key = governanceErrorKey(error);
      // The member's seat changed since the inventory was read: read it again before another try.
      if (key === "member-changed") void refresh(node.scopeId);
      setFailure(tErr(key));
      throw error;
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title", { context: node.title })} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!picked || reasonMissing) return;
            if (decision === "REVOKE") setConfirming(true);
            else void send().catch(() => undefined);
          }}
        >
          <Field invalid={touched && !picked}>
            <FieldLabel>{t("member")}</FieldLabel>
            <Select value={accessId} onValueChange={setAccessId} placeholder={t("memberPlaceholder")}>
              {reviewable.map((entry) => (
                <SelectItem key={entry.accessId} value={entry.accessId}>
                  <bdi>{memberLabel(entry, (suffix: string) => tAccess("unnamed", { suffix }))}</bdi>
                </SelectItem>
              ))}
            </Select>
            {touched && !picked ? <FieldError>{t("memberRequired")}</FieldError> : null}
          </Field>
          {callerListed ? <InlineAlert tone="info" title={t("anotherReviewer")} description={t("anotherReviewerBody")} /> : null}
          <Segmented<"RETAIN" | "REVOKE">
            label={t("decision")}
            value={decision}
            onValueChange={setDecision}
            options={[
              { value: "RETAIN", label: t("retain") },
              { value: "REVOKE", label: t("revoke") },
            ]}
          />
          <p className="text-xs text-fg-secondary">{decision === "REVOKE" ? t("revokeEffect") : t("retainEffect")}</p>
          <Field invalid={touched && reasonMissing}>
            <FieldLabel>{t("reason")}</FieldLabel>
            <Textarea dir="auto" value={reason} maxLength={REVIEW_REASON_MAX} onChange={(event) => setReason(event.target.value)} />
            {touched && reasonMissing ? <FieldError>{t("reasonRequired")}</FieldError> : null}
          </Field>
          {failure && !confirming ? <InlineAlert tone="danger" title={t("failed")} description={failure} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" variant={decision === "REVOKE" ? "destructive" : "primary"} disabled={create.isPending}>
              {decision === "REVOKE" ? t("submitRevoke") : t("submitRetain")}
            </Button>
          </DialogFooter>
        </form>
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          tone="destructive"
          title={t("confirm.title", { member: picked ? memberLabel(picked, (suffix: string) => tAccess("unnamed", { suffix })) : "" })}
          description={t("confirm.body", { context: node.title })}
          confirmLabel={t("confirm.action")}
          error={failure}
          onConfirm={send}
        />
      </DialogContent>
    </Dialog>
  );
}

/* ── Security audit (cursor pages: the trail is unbounded) ── */

const AUDIT_CATEGORIES = ["role", "access", "approval", "finance", "recovery", "invitation", "handover", "custody", "membership"] as const;
const auditCategory = (action: string) => {
  const head = action.split(".");
  const candidate = head[0] === "company" ? head[1] : head[0];
  return (AUDIT_CATEGORIES as readonly string[]).includes(candidate ?? "") ? (candidate as (typeof AUDIT_CATEGORIES)[number]) : null;
};

function AuditTrail() {
  const t = useTranslations("CompanyGovernance.access.audit");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const client = useQueryClient();
  const audit = useSecurityAudit(company.id, true);
  const restart = () => void client.resetQueries({ queryKey: companyKeys.item(company.id, "gov", "audit") });
  const rows = audit.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-xs text-fg-secondary">{t("note")}</p>
        <Button variant="secondary" size="sm" className="gap-1.5" disabled={audit.isFetching} onClick={restart}>
          <Icon icon={RefreshCw} size={14} />
          {t("refresh")}
        </Button>
      </div>
      {audit.isError ? (
        <ErrorState description={tErr(isGovernanceRefusal(audit.error) ? "forbidden" : governanceErrorKey(audit.error))} onRetry={restart} />
      ) : !audit.data ? (
        <AccessLoading />
      ) : rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} />
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={t("list")}>
          {rows.map((row) => {
            const category = auditCategory(row.action);
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-row bg-subtle px-3 py-2 text-sm">
                {category ? <span className="rounded-pill bg-scope-soft px-2.5 py-0.5 text-xs font-bold text-scope-deep">{t(`category.${category}`)}</span> : null}
                <code dir="ltr" className="min-w-0 flex-1 basis-48 break-all text-xs font-semibold text-fg">
                  {row.action}
                </code>
                <span className="text-xs text-fg-secondary">{t("actor", { id: row.actorId.slice(-8) })}</span>
                <span className="text-xs text-fg-secondary" title={row.occurredAt}>
                  {format.day(row.occurredAt)} · {format.relative(row.occurredAt)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {audit.hasNextPage ? (
        <Button variant="secondary" size="sm" className="self-start" disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
          {t("more")}
        </Button>
      ) : null}
    </div>
  );
}

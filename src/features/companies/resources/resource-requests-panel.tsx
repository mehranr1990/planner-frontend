"use client";

import { Check, Undo2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pills";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import {
  useDecideResourceRequest,
  useResourceRequestHistory,
  useResourceRequestRows,
  useResourceRows,
  useSubmitResourceRequest,
  useWithdrawResourceRequest,
} from "@/data/company-resource-queries";
import type { ResourceRequestRow, ResourceRequestState, ResourceRow } from "@/data/company-resource-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { DayField } from "@/features/goals/goal-sheet";
import { instantAtTime } from "@/lib/dates/clock-time";
import { useCompany, useCompanyWritable } from "../company-gate";
import { ReasonDialog } from "./resources-screen";
import { useResourceError, useWhen } from "./resource-support";

/*
 * P06-C · Resource requests: the list with a state filter, the details with history, approve / reject (only where the server's
 * role rule lets the caller decide) and withdraw (the requester). Approve and reject go through the one existing decision
 * adapter method that the Approvals screen also uses. Whether a window is free and whether the type has a published path
 * is the server's answer to the request, never a guess made here.
 */

type Filter = "all" | ResourceRequestState;
const TONE = { pending: "warning", approved: "success", rejected: "danger", withdrawn: "neutral" } as const;

export function RequestsPanel({ onNew }: { onNew: (() => void) | null }) {
  const t = useTranslations("CompanyResourceFlow.requests");
  const { company, departmentId } = useCompany();
  const when = useWhen();
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const requests = useResourceRequestRows(company.id, filter === "all" ? undefined : filter);
  const rows = (requests.data ?? []).filter((row) => departmentId === null || row.departmentId === departmentId);
  const open = rows.find((row) => row.id === openId) ?? null;
  return (
    <ProductCard as="section" aria-label={t("title")} className="gap-3 self-start">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-title text-fg">{t("title")}</h2>
        {onNew ? (
          <Button size="sm" variant="secondary" onClick={onNew}>
            {t("new")}
          </Button>
        ) : null}
      </div>
      <PillGroup<Filter>
        label={t("filter")}
        value={filter}
        onValueChange={setFilter}
        options={(["all", "pending", "approved", "rejected", "withdrawn"] as const).map((key) => ({ value: key, label: t(`state.${key}`) }))}
      />
      {requests.isError ? <ErrorState onRetry={() => void requests.refetch()} /> : null}
      {requests.isSuccess && rows.length === 0 ? <EmptyState title={t("empty")} size="compact" /> : null}
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <li key={row.id}>
            <button type="button" onClick={() => setOpenId(row.id)} className="flex w-full min-w-0 flex-col gap-1 rounded-row px-3 py-2.5 text-start inset-ring inset-ring-line">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <bdi className="min-w-0 truncate text-sm font-bold text-fg">{row.resourceName || t("unknownResource")}</bdi>
                <StatusChip tone={TONE[row.state]}>{t(`state.${row.state}`)}</StatusChip>
              </span>
              <span className="text-xs text-fg-secondary">
                <bdi>{row.requesterName || "—"}</bdi> · {t("window", { from: when(row.startAt), to: when(row.endAt) })}
              </span>
              {row.canDecide ? <span className="text-xs font-bold text-scope-deep">{t("waitingForYou")}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {open ? <RequestDetailsDialog key={open.id} request={open} onClose={() => setOpenId(null)} /> : null}
    </ProductCard>
  );
}

function RequestDetailsDialog({ request, onClose }: { request: ResourceRequestRow; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.requests");
  const tRole = useTranslations("CompanyResourceFlow.role");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const when = useWhen();
  const fail = useResourceError();
  const history = useResourceRequestHistory(company.id, request.departmentId, request.id);
  const decide = useDecideResourceRequest(company.id);
  const withdraw = useWithdrawResourceRequest(company.id);
  const [rejecting, setRejecting] = useState(false);
  const done = () => onClose();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={request.resourceName || t("unknownResource")} description={t("by", { name: request.requesterName || "—" })}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip tone={TONE[request.state]}>{t(`state.${request.state}`)}</StatusChip>
            <span className="text-xs text-fg-secondary">{t("window", { from: when(request.startAt), to: when(request.endAt) })}</span>
          </div>
          {request.reason ? (
            <div className="rounded-row bg-subtle px-3 py-2.5">
              <p className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("reason")}</p>
              <p className="text-sm text-fg">
                <bdi>{request.reason}</bdi>
              </p>
            </div>
          ) : null}
          {request.state === "pending" ? (
            <p className="text-xs text-fg-secondary">
              {t("step", { n: request.step + 1, total: request.stepCount })} · {t("pendingRoles", { roles: request.pendingRoles.map((role) => tRole(role)).join(" / ") })}
            </p>
          ) : null}
          {request.state === "approved" ? <InlineAlert tone="success" title={request.allocationId ? t("approvedAllocated") : t("approvedPlain")} /> : null}
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("history")}</p>
            {history.isError ? <p className="text-xs text-danger-text">{t("historyFailed")}</p> : null}
            {history.data?.length === 0 ? <p className="text-xs text-fg-muted">{t("historyEmpty")}</p> : null}
            <ol className="flex flex-col gap-1">
              {(history.data ?? []).map((event) => (
                <li key={event.id} className="text-xs text-fg-secondary">
                  <span className="font-bold text-fg">{t(`event.${event.kind}`)}</span> · <bdi>{event.actorName || "—"}</bdi> · {when(event.createdAt)}
                  {event.reason ? (
                    <>
                      {" "}
                      · <bdi>{event.reason}</bdi>
                    </>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
          {request.state === "pending" && !request.canDecide && !request.mine ? <p className="text-xs text-fg-muted">{t("notYourStep")}</p> : null}
          {decide.isError ? <InlineAlert tone="danger" title={fail(decide.error)} /> : null}
          {withdraw.isError ? <InlineAlert tone="danger" title={fail(withdraw.error)} /> : null}
          <DialogFooter className="sheet-actions">
            {request.state === "pending" && request.mine && writable ? (
              <Button variant="secondary" className="gap-1.5" loading={withdraw.isPending} onClick={() => withdraw.mutate({ requestId: request.id }, { onSuccess: () => { toast({ title: t("withdrawn") }); done(); } })}>
                <Undo2 aria-hidden size={14} />
                {t("withdraw")}
              </Button>
            ) : null}
            {request.canDecide && writable ? (
              <>
                <Button variant="ghost" className="gap-1.5" onClick={() => setRejecting(true)}>
                  <X aria-hidden size={14} />
                  {t("reject")}
                </Button>
                <Button className="gap-1.5" loading={decide.isPending} onClick={() => decide.mutate({ requestId: request.id, decision: "approved", reason: null }, { onSuccess: () => { toast({ title: t("approved") }); done(); } })}>
                  <Check aria-hidden size={14} />
                  {t("approve")}
                </Button>
              </>
            ) : null}
          </DialogFooter>
        </div>
        {rejecting ? (
          <ReasonDialog
            title={t("rejectTitle")}
            label={t("rejectReason")}
            submit={t("rejectSubmit")}
            pending={decide.isPending}
            onClose={() => setRejecting(false)}
            onSubmit={(reason) => decide.mutate({ requestId: request.id, decision: "rejected", reason }, { onSuccess: () => { toast({ title: t("rejected") }); setRejecting(false); done(); } })}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const toInstant = (day: string, time: string) => new Date(instantAtTime(day, time)).toISOString();

/**
 * Asks for a resource for a window. The server accepts only when the type has a published approval path and the window is
 * free; its refusal is shown as such. Managers (who can read paths) are told up front when a type has none published.
 */
export function RequestDialog({ initial, onClose }: { initial: ResourceRow | null; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.requestDialog");
  const { company } = useCompany();
  const fail = useResourceError();
  const resources = useResourceRows(company.id);
  const submit = useSubmitResourceRequest(company.id);
  // A resource without a type can never be requested (the server needs the type's published path).
  const options = (resources.data ?? []).filter((row) => row.state === "active" && row.typeId !== null);
  const today = getPlannerToday();
  const [resourceId, setResourceId] = useState(initial?.id ?? "");
  const [day, setDay] = useState<string | null>(today);
  const [endDay, setEndDay] = useState<string | null>(today);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("17:00");
  const [reason, setReason] = useState("");
  const [actionId, setActionId] = useState(() => crypto.randomUUID());
  const [touched, setTouched] = useState(false);
  const resource = options.find((row) => row.id === resourceId);
  const invalid = !resource || !day || !endDay || (day === endDay ? from >= to : day > endDay);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (invalid || !resource || !day || !endDay) return;
            submit.mutate(
              { departmentId: resource.departmentId, resourceId: resource.id, input: { actionId, startAt: toInstant(day, from), endAt: toInstant(endDay, to), reason } },
              {
                onSuccess: () => { toast({ title: t("sent"), description: t("sentBody") }); onClose(); },
                onError: () => setActionId(crypto.randomUUID()),
              },
            );
          }}
        >
          <Field invalid={touched && !resource}>
            <FieldLabel>{t("resource")}</FieldLabel>
            <Select value={resourceId} onValueChange={setResourceId} placeholder={t("choose")}>
              {options.map((row) => (
                <SelectItem key={row.id} value={row.id}>
                  {row.title}
                </SelectItem>
              ))}
            </Select>
            {touched && !resource ? <FieldError>{t("resourceRequired")}</FieldError> : null}
          </Field>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            <DayField label={t("fromDay")} emptyLabel={t("fromDay")} value={day} onChange={setDay} />
            <Field>
              <FieldLabel>{t("fromTime")}</FieldLabel>
              <Input type="time" dir="ltr" value={from} onChange={(event) => setFrom(event.target.value)} />
            </Field>
            <DayField label={t("toDay")} emptyLabel={t("toDay")} value={endDay} onChange={setEndDay} />
            <Field>
              <FieldLabel>{t("toTime")}</FieldLabel>
              <Input type="time" dir="ltr" value={to} onChange={(event) => setTo(event.target.value)} />
            </Field>
          </div>
          {touched && invalid && resource ? <p className="text-xs font-semibold text-danger-text">{t("datesInvalid")}</p> : null}
          <Field>
            <FieldLabel>{t("reason")}</FieldLabel>
            <Textarea dir="auto" maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <p className="text-xs text-fg-muted">{t("rule")}</p>
          {submit.isError ? <InlineAlert tone="danger" title={t("refused")} description={fail(submit.error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" loading={submit.isPending}>
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

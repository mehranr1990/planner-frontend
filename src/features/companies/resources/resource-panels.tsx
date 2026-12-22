"use client";

import { Check, Play, Undo2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerNow, getPlannerToday } from "@/data/clock";
import {
  useAllocateResource,
  useCancelAllocation,
  useChangeMaintenance,
  useIssueCustody,
  useResourceAllocations,
  useResourceCustody,
  useResourceMaintenance,
  useReturnAllocation,
  useReturnCustody,
  useScheduleMaintenance,
  useScopeMembers,
  useSetAllocationTitle,
} from "@/data/company-resource-queries";
import type { AllocationRow, MemberOption, ResourceRow } from "@/data/company-resource-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { DayField } from "@/features/goals/goal-sheet";
import { instantAtTime } from "@/lib/dates/clock-time";
import { useCompany } from "../company-gate";
import { useResourceError, useWhen } from "./resource-support";

/*
 * P06-C · The opened resource's bookings (allocations), custody and maintenance. Bookings are created, cancelled and
 * returned by managers (the server's own rule; a member asks through a request). A booking's title is set by the person it
 * is for. Custody and maintenance apply to equipment only, never to rooms. Overlap with another booking, open custody or
 * open maintenance is refused by the server: nothing here predicts availability.
 */

const toInstant = (day: string, time: string) => new Date(instantAtTime(day, time)).toISOString();

function MemberSelect({ members, value, onChange, label }: { members: MemberOption[]; value: string; onChange: (accessId: string) => void; label: string }) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Select value={value} onValueChange={onChange}>
        {members.map((member) => (
          <SelectItem key={member.accessId} value={member.accessId}>
            {member.name || member.accessId.slice(0, 8)}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
}

/** The members of a context; the first is chosen until the caller picks one. */
function useMemberChoice(resource: ResourceRow, enabled: boolean) {
  const { company, me } = useCompany();
  const members = useScopeMembers(company.id, resource.departmentId, enabled);
  const [picked, setPicked] = useState("");
  const list = members.data ?? [];
  const chosen = list.find((member) => member.accessId === picked) ?? list.find((member) => member.accessId === me.id) ?? list[0];
  return { members, list, chosen, setPicked };
}

const ALLOCATION_TONE = { allocated: "info", canceled: "neutral", returned: "success" } as const;

export function AllocationsPanel({ resource }: { resource: ResourceRow }) {
  const t = useTranslations("CompanyResourceFlow.allocations");
  const { company } = useCompany();
  const when = useWhen();
  const fail = useResourceError();
  const rows = useResourceAllocations(company.id, resource.departmentId, resource.id);
  const cancel = useCancelAllocation(company.id);
  const giveBack = useReturnAllocation(company.id);
  const [titling, setTitling] = useState<AllocationRow | null>(null);
  if (rows.isError) return <InlineAlert tone="danger" title={t("loadFailed")} />;
  if (!rows.data) return <p className="text-xs text-fg-muted">{t("loading")}</p>;
  const sorted = [...rows.data].sort((a, b) => b.startAt.localeCompare(a.startAt));
  return (
    <div className="flex flex-col gap-3">
      {resource.canManage && resource.state === "active" ? <AssignForm resource={resource} /> : null}
      {sorted.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {sorted.map((row) => {
          const started = Date.parse(row.startAt) <= Date.parse(getPlannerNow());
          return (
            <li key={row.id} className="flex flex-col gap-1.5 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-fg">
                  <bdi>{row.memberName || "—"}</bdi>
                </span>
                <StatusChip tone={ALLOCATION_TONE[row.state]}>{t(`state.${row.state}`)}</StatusChip>
              </div>
              <span className="text-xs text-fg-secondary">{t("window", { from: when(row.startAt), to: when(row.endAt) })}</span>
              {row.state === "allocated" ? (
                <div className="flex flex-wrap gap-2">
                  {row.mine ? (
                    <Button size="sm" variant="ghost" onClick={() => setTitling(row)}>
                      {t("title")}
                    </Button>
                  ) : null}
                  {resource.canManage ? (
                    <>
                      <ConfirmDialog
                        title={t("cancelTitle")}
                        description={t("cancelBody")}
                        confirmLabel={t("cancel")}
                        tone="destructive"
                        error={cancel.isError ? fail(cancel.error) : undefined}
                        onConfirm={() => cancel.mutateAsync({ departmentId: resource.departmentId, allocationId: row.id }).then(() => toast({ title: t("canceled") }))}
                        trigger={
                          <Button size="sm" variant="secondary" className="gap-1.5">
                            <X aria-hidden size={14} />
                            {t("cancel")}
                          </Button>
                        }
                      />
                      <ConfirmDialog
                        title={t("returnTitle")}
                        description={started ? t("returnBody") : t("returnNotStarted")}
                        confirmLabel={t("return")}
                        error={giveBack.isError ? fail(giveBack.error) : undefined}
                        onConfirm={() => giveBack.mutateAsync({ departmentId: resource.departmentId, allocationId: row.id }).then(() => toast({ title: t("returned") }))}
                        trigger={
                          <Button size="sm" variant="secondary" className="gap-1.5">
                            <Undo2 aria-hidden size={14} />
                            {t("return")}
                          </Button>
                        }
                      />
                    </>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {titling ? <TitleDialog resource={resource} allocation={titling} onClose={() => setTitling(null)} /> : null}
    </div>
  );
}

function TitleDialog({ resource, allocation, onClose }: { resource: ResourceRow; allocation: AllocationRow; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.allocations");
  const { company } = useCompany();
  const fail = useResourceError();
  const [title, setTitle] = useState("");
  const [shared, setShared] = useState(false);
  const save = useSetAllocationTitle(company.id);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t("titleDialog")}
      description={
        <span className="flex flex-col gap-3">
          <span>{t("titleBody")}</span>
          <Field>
            <FieldLabel>{t("titleLabel")}</FieldLabel>
            <Input dir="auto" maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Checkbox label={t("shared")} checked={shared} onCheckedChange={(on) => setShared(on === true)} />
        </span>
      }
      confirmLabel={t("saveTitle")}
      error={save.isError ? fail(save.error) : undefined}
      onConfirm={() =>
        save.mutateAsync({ departmentId: resource.departmentId, allocationId: allocation.id, title: title.trim() || null, shared }).then(() => {
          toast({ title: t("titleSaved") });
          onClose();
        })
      }
    />
  );
}

/** A manager assigns the resource to a member of the context for a window; the server refuses any overlap. */
function AssignForm({ resource }: { resource: ResourceRow }) {
  const t = useTranslations("CompanyResourceFlow.allocations");
  const { company } = useCompany();
  const fail = useResourceError();
  const { chosen, list, setPicked } = useMemberChoice(resource, true);
  const today = getPlannerToday();
  const [day, setDay] = useState<string | null>(today);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("17:00");
  const [actionId, setActionId] = useState(() => crypto.randomUUID());
  const allocate = useAllocateResource(company.id);
  const invalid = !chosen || !day || from >= to;
  return (
    <form
      method="post"
      className="flex flex-col gap-3 rounded-row bg-subtle px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (invalid || !chosen || !day) return;
        allocate.mutate(
          { departmentId: resource.departmentId, resourceId: resource.id, input: { actionId, member: { accessId: chosen.accessId, generation: chosen.generation }, startAt: toInstant(day, from), endAt: toInstant(day, to) } },
          { onSuccess: () => { toast({ title: t("assigned") }); setActionId(crypto.randomUUID()); }, onError: () => setActionId(crypto.randomUUID()) },
        );
      }}
    >
      <p className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("assign")}</p>
      <MemberSelect members={list} value={chosen?.accessId ?? ""} onChange={setPicked} label={t("member")} />
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-end gap-2">
        <DayField label={t("day")} emptyLabel={t("day")} value={day} onChange={setDay} />
        <Field>
          <FieldLabel>{t("from")}</FieldLabel>
          <Input type="time" dir="ltr" value={from} onChange={(event) => setFrom(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel>{t("to")}</FieldLabel>
          <Input type="time" dir="ltr" value={to} onChange={(event) => setTo(event.target.value)} />
        </Field>
      </div>
      {allocate.isError ? <InlineAlert tone="danger" title={fail(allocate.error)} /> : null}
      <Button type="submit" size="sm" className="self-start" loading={allocate.isPending} disabled={invalid}>
        {t("assignSubmit")}
      </Button>
      <p className="text-xs text-fg-muted">{t("assignNote")}</p>
    </form>
  );
}

export function CustodyPanel({ resource }: { resource: ResourceRow }) {
  const t = useTranslations("CompanyResourceFlow.custody");
  const { company } = useCompany();
  const when = useWhen();
  const fail = useResourceError();
  const rows = useResourceCustody(company.id, resource.departmentId, resource.id);
  const issue = useIssueCustody(company.id);
  const back = useReturnCustody(company.id);
  const { chosen, list, setPicked } = useMemberChoice(resource, true);
  const [expected, setExpected] = useState<string | null>(null);
  const [actionId, setActionId] = useState(() => crypto.randomUUID());
  if (rows.isError) return <InlineAlert tone="danger" title={t("loadFailed")} />;
  if (!rows.data) return <p className="text-xs text-fg-muted">{t("loading")}</p>;
  const sorted = [...rows.data].sort((a, b) => b.assignedAt.localeCompare(a.assignedAt));
  return (
    <div className="flex flex-col gap-3">
      {resource.state === "active" ? (
        <form
          method="post"
          className="flex flex-col gap-3 rounded-row bg-subtle px-3 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!chosen) return;
            issue.mutate(
              {
                departmentId: resource.departmentId,
                resourceId: resource.id,
                actionId,
                member: { accessId: chosen.accessId, generation: chosen.generation },
                expectedReturnAt: expected ? toInstant(expected, "18:00") : null,
              },
              { onSuccess: () => { toast({ title: t("issued") }); setActionId(crypto.randomUUID()); setExpected(null); }, onError: () => setActionId(crypto.randomUUID()) },
            );
          }}
        >
          <p className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("handOver")}</p>
          <MemberSelect members={list} value={chosen?.accessId ?? ""} onChange={setPicked} label={t("member")} />
          <DayField label={t("expected")} emptyLabel={t("noExpected")} clearLabel={t("clear")} value={expected} onChange={setExpected} />
          {issue.isError ? <InlineAlert tone="danger" title={fail(issue.error)} /> : null}
          <Button type="submit" size="sm" className="self-start" loading={issue.isPending} disabled={!chosen}>
            {t("handOverSubmit")}
          </Button>
          <p className="text-xs text-fg-muted">{t("note")}</p>
        </form>
      ) : null}
      {sorted.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {sorted.map((row) => (
          <li key={row.id} className="flex flex-col gap-1.5 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <bdi className="text-sm font-bold text-fg">{row.memberName || "—"}</bdi>
              <StatusChip tone={row.returnedAt ? "success" : "info"}>{row.returnedAt ? t("returnedChip") : t("holding")}</StatusChip>
            </div>
            <span className="text-xs text-fg-secondary">
              {t("since", { when: when(row.assignedAt) })}
              {row.expectedReturnAt ? ` · ${t("expectedBy", { when: when(row.expectedReturnAt) })}` : ""}
              {row.returnedAt ? ` · ${t("returnedAt", { when: when(row.returnedAt) })}` : ""}
            </span>
            {!row.returnedAt ? (
              <>
                <ConfirmDialog
                  title={t("returnTitle")}
                  description={t("returnBody")}
                  confirmLabel={t("markReturned")}
                  error={back.isError ? fail(back.error) : undefined}
                  onConfirm={() => back.mutateAsync({ departmentId: resource.departmentId, resourceId: resource.id, custodyId: row.id }).then(() => toast({ title: t("returned") }))}
                  trigger={
                    <Button size="sm" variant="secondary" className="gap-1.5 self-start">
                      <Check aria-hidden size={14} />
                      {t("markReturned")}
                    </Button>
                  }
                />
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const MAINTENANCE_TONE = { scheduled: "warning", "in-progress": "info", completed: "success", canceled: "neutral" } as const;

export function MaintenancePanel({ resource }: { resource: ResourceRow }) {
  const t = useTranslations("CompanyResourceFlow.maintenance");
  const { company } = useCompany();
  const when = useWhen();
  const fail = useResourceError();
  const rows = useResourceMaintenance(company.id, resource.departmentId, resource.id);
  const schedule = useScheduleMaintenance(company.id);
  const change = useChangeMaintenance(company.id);
  const { chosen, list, setPicked } = useMemberChoice(resource, true);
  const [kind, setKind] = useState("");
  const [reason, setReason] = useState("");
  const [day, setDay] = useState<string | null>(getPlannerToday());
  const [time, setTime] = useState("09:00");
  const [actionId, setActionId] = useState(() => crypto.randomUUID());
  if (rows.isError) return <InlineAlert tone="danger" title={t("loadFailed")} />;
  if (!rows.data) return <p className="text-xs text-fg-muted">{t("loading")}</p>;
  const sorted = [...rows.data].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  const invalid = !kind.trim() || !day || !chosen;
  return (
    <div className="flex flex-col gap-3">
      {resource.state === "active" ? (
        <form
          method="post"
          className="flex flex-col gap-3 rounded-row bg-subtle px-3 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (invalid || !chosen || !day) return;
            schedule.mutate(
              {
                departmentId: resource.departmentId,
                resourceId: resource.id,
                actionId,
                kind: kind.trim(),
                reason: reason.trim() || null,
                scheduledAt: toInstant(day, time),
                responsible: { accessId: chosen.accessId, generation: chosen.generation },
              },
              { onSuccess: () => { toast({ title: t("scheduled") }); setActionId(crypto.randomUUID()); setKind(""); setReason(""); }, onError: () => setActionId(crypto.randomUUID()) },
            );
          }}
        >
          <p className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("schedule")}</p>
          <Field>
            <FieldLabel>{t("kind")}</FieldLabel>
            <Input dir="auto" maxLength={100} value={kind} onChange={(event) => setKind(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("reason")}</FieldLabel>
            <Input dir="auto" maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
            <DayField label={t("day")} emptyLabel={t("day")} value={day} onChange={setDay} />
            <Field>
              <FieldLabel>{t("time")}</FieldLabel>
              <Input type="time" dir="ltr" value={time} onChange={(event) => setTime(event.target.value)} />
            </Field>
          </div>
          <MemberSelect members={list} value={chosen?.accessId ?? ""} onChange={setPicked} label={t("responsible")} />
          {schedule.isError ? <InlineAlert tone="danger" title={fail(schedule.error)} /> : null}
          <Button type="submit" size="sm" className="self-start" loading={schedule.isPending} disabled={invalid}>
            {t("scheduleSubmit")}
          </Button>
          <p className="text-xs text-fg-muted">{t("note")}</p>
        </form>
      ) : null}
      {change.isError ? <InlineAlert tone="danger" title={fail(change.error)} /> : null}
      {sorted.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {sorted.map((row) => {
          const open = row.state === "scheduled" || row.state === "in-progress";
          const go = (state: "in-progress" | "completed" | "canceled") => change.mutate({ departmentId: resource.departmentId, resourceId: resource.id, maintenanceId: row.id, state }, { onSuccess: () => toast({ title: t("updated") }) });
          return (
            <li key={row.id} className="flex flex-col gap-1.5 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <bdi className="text-sm font-bold text-fg">{row.kind}</bdi>
                <StatusChip tone={MAINTENANCE_TONE[row.state]}>{t(`state.${row.state}`)}</StatusChip>
              </div>
              <span className="text-xs text-fg-secondary">
                {t("scheduledFor", { when: when(row.scheduledAt) })} · <bdi>{row.responsibleName || "—"}</bdi>
              </span>
              {row.reason ? (
                <span className="text-xs text-fg-secondary">
                  <bdi>{row.reason}</bdi>
                </span>
              ) : null}
              {open ? (
                <div className="flex flex-wrap gap-2">
                  {row.state === "scheduled" ? (
                    <Button size="sm" variant="secondary" className="gap-1.5" disabled={change.isPending} onClick={() => go("in-progress")}>
                      <Play aria-hidden size={14} />
                      {t("start")}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="secondary" className="gap-1.5" disabled={change.isPending} onClick={() => go("completed")}>
                    <Check aria-hidden size={14} />
                    {t("complete")}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => go("canceled")}>
                    {t("cancel")}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}


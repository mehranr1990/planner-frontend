"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import { useCreateAvailability, useMemberAvailability, useResourceRows, useResourceUsage, useScopeMembers, useUpdateAvailability } from "@/data/company-resource-queries";
import type { AvailabilityRow, MemberOption } from "@/data/company-resource-repo";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { DayField } from "@/features/goals/goal-sheet";
import { addDaysToDay, instantAtTime } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { durationParts, useResourceError } from "./resource-support";
import { useManageableContexts } from "./resource-types-dialog";

/*
 * P06-C · Capacity tab (live): member availability and the resource usage report.
 * Availability is a per-member, per-day number of available minutes (a capacity input: nothing here is resource
 * availability). A member edits their own days; a manager edits the members of the context. An empty day is unknown,
 * never 0. The usage report shows only what the server observed: "unknown" is not 0%.
 */

/** Every context the caller may look at: the manageable ones, else the caller's own department / the company. */
function useContexts() {
  const { company } = useCompany();
  const manageable = useManageableContexts();
  return { manageable, contexts: manageable.length ? manageable : [{ id: company.departmentId, name: company.departmentName ?? company.name }] };
}

export function AvailabilityGrid() {
  const t = useTranslations("CompanyResourceFlow.availability");
  const { company, me } = useCompany();
  const format = useCompanyFormat(company.currency);
  const fail = useResourceError();
  const { manageable, contexts } = useContexts();
  const [picked, setPicked] = useState("");
  const context = contexts.find((entry) => (entry.id ?? "root") === picked) ?? contexts.find((entry) => entry.id === company.departmentId) ?? contexts[0]!;
  const rows = useMemberAvailability(company.id, context.id);
  const members = useScopeMembers(company.id, context.id);
  const create = useCreateAvailability(company.id);
  const update = useUpdateAvailability(company.id);
  const [start, setStart] = useState(getPlannerToday());
  const days = Array.from({ length: 7 }, (_, index) => addDaysToDay(start, index));
  const self = members.data?.find((member) => member.accessId === me.id);
  // A manager edits every member; anyone else edits only their own days (the server decides every write).
  const manager = manageable.some((entry) => entry.id === context.id);
  const shown: MemberOption[] = manager ? (members.data ?? []) : self ? [self] : [];
  const byCell = new Map<string, AvailabilityRow>((rows.data ?? []).map((row) => [`${row.memberAccessId}|${row.date}`, row]));
  const error = create.error ?? update.error;

  const save = (member: MemberOption, date: string, raw: string) => {
    const existing = byCell.get(`${member.accessId}|${date}`);
    const value = raw.trim() === "" ? null : Number(raw);
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 1440)) return;
    if (existing) {
      if (existing.availableMinutes === value) return;
      update.mutate({ departmentId: context.id, row: existing, availableMinutes: value }, { onSuccess: () => toast({ title: t("saved") }) });
    } else if (value !== null) {
      create.mutate(
        { departmentId: context.id, actionId: crypto.randomUUID(), member: { accessId: member.accessId, generation: member.generation }, date, timezone: getPlannerTimeZone(), availableMinutes: value },
        { onSuccess: () => toast({ title: t("saved") }) },
      );
    }
  };

  return (
    <ProductCard as="section" aria-label={t("title")} className="gap-3 overflow-x-auto">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="type-title text-fg">{t("title")}</h2>
          <p className="text-xs text-fg-secondary">{t("note")}</p>
        </div>
        <div className="flex items-center gap-2">
          {contexts.length > 1 ? (
            <Field className="min-w-40">
              <FieldLabel>{t("context")}</FieldLabel>
              <Select value={context.id ?? "root"} onValueChange={setPicked}>
                {contexts.map((entry) => (
                  <SelectItem key={entry.id ?? "root"} value={entry.id ?? "root"}>
                    {entry.name}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : null}
          <IconButton icon={ChevronLeft} label={t("previous")} variant="ghost" onClick={() => setStart(addDaysToDay(start, -7))} />
          <IconButton icon={ChevronRight} label={t("next")} variant="ghost" onClick={() => setStart(addDaysToDay(start, 7))} />
        </div>
      </div>
      {rows.isError || members.isError ? <ErrorState onRetry={() => { void rows.refetch(); void members.refetch(); }} /> : null}
      {rows.isSuccess && members.isSuccess && shown.length === 0 ? <EmptyState title={t("empty")} size="compact" /> : null}
      {shown.length > 0 ? (
        <table className="w-full min-w-[34rem] border-separate border-spacing-1 text-sm">
          <caption className="sr-only">{t("title")}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-32 text-start text-xs font-semibold text-fg-muted">
                {t("member")}
              </th>
              {days.map((date) => (
                <th key={date} scope="col" className="text-center text-xs font-semibold text-fg-muted">
                  {format.day(date)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((member) => (
              <tr key={member.accessId}>
                <th scope="row" className="text-start text-xs font-bold text-fg">
                  <bdi>{member.name || "—"}</bdi>
                </th>
                {days.map((date) => {
                  const cell = byCell.get(`${member.accessId}|${date}`);
                  return (
                    <td key={date}>
                      <input
                        key={`${cell?.id ?? "none"}-${cell?.revision ?? 0}`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={1440}
                        step={15}
                        dir="ltr"
                        aria-label={t("cell", { name: member.name || "—", date: format.day(date) })}
                        placeholder="—"
                        defaultValue={cell?.availableMinutes ?? ""}
                        onBlur={(event) => save(member, date, event.target.value)}
                        className="h-9 w-full min-w-14 rounded-tile bg-subtle px-2 text-center text-xs font-semibold tabular text-fg inset-ring inset-ring-line"
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {error ? <InlineAlert tone="danger" title={fail(error)} /> : null}
    </ProductCard>
  );
}

const toInstant = (day: string, time: string) => new Date(instantAtTime(day, time)).toISOString();

/** The server's usage figures for a date range (at most 366 days) of one context. */
export function UsageReportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.usage");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const fail = useResourceError();
  const contexts = useManageableContexts();
  const [picked, setPicked] = useState("");
  const context = contexts.find((entry) => (entry.id ?? "root") === picked) ?? contexts[0];
  const today = getPlannerToday();
  const [from, setFrom] = useState<string | null>(addDaysToDay(today, -29));
  const [to, setTo] = useState<string | null>(today);
  const valid = from !== null && to !== null && from <= to;
  const range = valid && from && to ? { from: toInstant(from, "00:00"), to: toInstant(addDaysToDay(to, 1), "00:00") } : null;
  const usage = useResourceUsage(company.id, context?.id ?? null, context ? range : null);
  const resources = useResourceRows(company.id);
  const names = new Map((resources.data ?? []).map((row) => [row.id, row.title]));
  const hours = (milliseconds: number): ReactNode => {
    const { hours: h, minutes } = durationParts(milliseconds);
    return t("duration", { hours: format.number(h), minutes: format.number(minutes) });
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")} size="lg">
        {!context ? (
          <InlineAlert tone="info" title={t("noContext")} />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {contexts.length > 1 ? (
                <Field>
                  <FieldLabel>{t("context")}</FieldLabel>
                  <Select value={context.id ?? "root"} onValueChange={setPicked}>
                    {contexts.map((entry) => (
                      <SelectItem key={entry.id ?? "root"} value={entry.id ?? "root"}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </Select>
                </Field>
              ) : null}
              <DayField label={t("from")} emptyLabel={t("from")} value={from} onChange={setFrom} />
              <DayField label={t("to")} emptyLabel={t("to")} value={to} onChange={setTo} />
            </div>
            {!valid ? <p className="text-xs font-semibold text-danger-text">{t("rangeInvalid")}</p> : null}
            {usage.isError ? <InlineAlert tone="danger" title={fail(usage.error)} /> : null}
            {usage.isSuccess && usage.data.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
            {usage.isSuccess && usage.data.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[30rem] text-sm">
                  <caption className="sr-only">{t("title")}</caption>
                  <thead>
                    <tr className="text-xs text-fg-muted">
                      <th scope="col" className="text-start font-semibold">{t("resource")}</th>
                      <th scope="col" className="text-start font-semibold">{t("booked")}</th>
                      <th scope="col" className="text-start font-semibold">{t("occupancy")}</th>
                      <th scope="col" className="text-start font-semibold">{t("custody")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.data.map((line) => (
                      <tr key={line.resourceId} className="border-t border-line">
                        <th scope="row" className="py-1.5 text-start font-bold text-fg">
                          <bdi>{names.get(line.resourceId) ?? line.resourceId.slice(0, 8)}</bdi>
                        </th>
                        <td className="tabular">{line.occupancyObserved ? hours(line.bookedMilliseconds) : t("unknown")}</td>
                        <td className="tabular">{line.occupancyObserved && line.occupancyBasisPoints !== null ? format.percent(line.occupancyBasisPoints / 100) : t("unknown")}</td>
                        <td className="tabular">{line.custodyObserved ? hours(line.custodyMilliseconds) : t("unknown")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <p className="text-xs text-fg-muted">{t("note")}</p>
            <Button variant="secondary" className="self-end" onClick={onClose}>
              {t("close")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

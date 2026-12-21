"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent, type ReactNode } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ErrorState, LoadingState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import type { TeamFigures } from "@/data/personal-services";
import { useSetTeamCapacity, useTeamFigures } from "@/data/personal-services-queries";
import { useProjectFormat } from "@/features/projects/format";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { useTeam } from "../team-gate";

/*
 * FND-7 · Team workload, capacity and forecast exactly as the server computes them for the next four
 * weeks. Nothing is recalculated here: an unknown value reads "Unknown" (never 0), a view the server does
 * not serve to this person is not shown, and the forecast is labelled advisory. Daily capacity can be set
 * per member and day; minutes left empty record "unknown", 0 records "not working".
 */
export function TeamFiguresPanel() {
  const t = useTranslations("TeamFigures");
  const { team, capabilities } = useTeam();
  const today = getPlannerToday();
  const range = { from: today, to: addDaysToDay(today, 27) };
  const figures = useTeamFigures(team.id, range);
  return (
    <section aria-labelledby="team-figures" className="flex flex-col gap-4 rounded-[28px] bg-surface p-4">
      <div className="flex flex-col gap-1">
        <h2 id="team-figures" className="text-sm font-bold text-fg">
          {t("title")}
        </h2>
        <p className="text-xs font-medium text-fg-secondary">{t("basis")}</p>
      </div>
      {figures.isPending ? <LoadingState label={t("loading")} /> : null}
      {figures.isError ? <ErrorState title={t("failed")} onRetry={() => void figures.refetch()} /> : null}
      {figures.data ? <Body data={figures.data} canSetCapacity={capabilities.editAnyTask} teamId={team.id} /> : null}
    </section>
  );
}

function Tile({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-row bg-subtle px-3 py-2">
      <dt className="text-xs font-semibold text-fg-secondary">{label}</dt>
      <dd className="text-sm font-bold text-fg tabular">{value}</dd>
      {hint ? <dd className="text-xs text-fg-muted">{hint}</dd> : null}
    </div>
  );
}

function useMinutes() {
  const t = useTranslations("TeamFigures");
  const format = useProjectFormat();
  return (value: number | null) => (value === null ? t("unknown") : t("duration", { h: format.number(Math.floor(value / 60)), m: format.number(value % 60) }));
}

function Body({ data, canSetCapacity, teamId }: { data: TeamFigures; canSetCapacity: boolean; teamId: string }) {
  const t = useTranslations("TeamFigures");
  const format = useProjectFormat();
  const minutes = useMinutes();
  const none = !data.workload && !data.portfolio && !data.availability && !data.forecast && !data.crossTeam && !data.readiness && !data.capacity;
  if (none) return <InlineAlert tone="info" title={t("notServed")} />;
  return (
    <div className="flex flex-col gap-4">
      {data.availability ? (
        <dl aria-label={t("availability")} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Tile label={t("net")} value={minutes(data.availability.netAvailableMinutes)} hint={data.availability.unknownDays > 0 ? t("unknownDays", { n: format.number(data.availability.unknownDays) }) : undefined} />
          <Tile label={t("reserved")} value={minutes(data.availability.reservedMinutes)} />
          <Tile label={t("timeOff")} value={minutes(data.availability.timeOffMinutes)} />
          <Tile label={t("booked")} value={data.availability.bookedBasisPoints === null ? t("unknown") : format.percent(data.availability.bookedBasisPoints / 100)} />
          <Tile label={t("missingEstimates")} value={format.number(data.availability.missingEstimates)} />
          <Tile label={t("hiddenProjectWork")} value={data.availability.hiddenProjectWork === "UNKNOWN" ? t("unknown") : data.availability.hiddenProjectWork} />
        </dl>
      ) : null}
      {data.forecast ? (
        <p className="rounded-row bg-subtle px-3 py-2 text-xs text-fg-secondary">
          {t("forecast", { over: minutes(data.forecast.overallocatedMinutes), unknown: format.number(data.forecast.unknownEstimates) })} {data.forecast.advisory ? t("advisory") : ""}
        </p>
      ) : null}
      {data.workload ? (
        <div className="-mx-2 overflow-x-auto px-2">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">{t("workload")}</caption>
            <thead className="text-xs font-semibold text-fg-muted">
              <tr>
                {(["member", "capacity", "allocated", "overbooked", "estimated"] as const).map((key) => (
                  <th key={key} scope="col" className="pb-2 text-start font-semibold">
                    {t(`col.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.workload.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-3 text-xs text-fg-secondary">
                    {t("noWorkload")}
                  </td>
                </tr>
              ) : null}
              {data.workload.map((row) => (
                <tr key={row.accessId} className="border-t border-line">
                  <td className="py-2 pe-3">
                    <bdi>{row.name || t("someone")}</bdi>
                  </td>
                  <td className="py-2 pe-3 tabular">
                    {minutes(row.capacityMinutes)}
                    {row.capacityMinutes !== null && row.unknownCapacityDays > 0 ? <span className="block text-xs text-fg-muted">{t("partial", { n: format.number(row.unknownCapacityDays) })}</span> : null}
                  </td>
                  <td className="py-2 pe-3 tabular">{minutes(row.allocatedMinutes)}</td>
                  <td className="py-2 pe-3 tabular">{minutes(row.overbookedMinutes)}</td>
                  <td className="py-2 tabular">
                    {minutes(row.estimatedMinutes)}
                    {row.unknownEstimates > 0 ? <span className="block text-xs text-fg-muted">{t("unknownEstimates", { n: format.number(row.unknownEstimates) })}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {data.portfolio ? (
          <>
            <Tile label={t("tasks")} value={format.number(data.portfolio.taskCount)} />
            <Tile label={t("overdue")} value={format.number(data.portfolio.overdueTaskCount)} />
            <Tile label={t("estimated")} value={minutes(data.portfolio.estimatedMinutes)} hint={data.portfolio.unknownEstimates > 0 ? t("unknownEstimates", { n: format.number(data.portfolio.unknownEstimates) }) : undefined} />
          </>
        ) : null}
        {data.crossTeam ? (
          <>
            <Tile label={t("crossTasks")} value={format.number(data.crossTeam.distinctTasks)} />
            <Tile label={t("crossEstimated")} value={minutes(data.crossTeam.knownEstimatedMinutes)} hint={data.crossTeam.unknownEstimates > 0 ? t("unknownEstimates", { n: format.number(data.crossTeam.unknownEstimates) }) : undefined} />
            <Tile label={t("crossCapacity")} value={minutes(data.crossTeam.capacityMinutes)} />
          </>
        ) : null}
        {data.readiness ? (
          <>
            <Tile label={t("ready")} value={format.number(data.readiness.ready)} />
            <Tile label={t("blocked")} value={format.number(data.readiness.blocked)} />
          </>
        ) : null}
      </dl>
      {data.capacity ? <CapacityGrid data={data} canSet={canSetCapacity} teamId={teamId} /> : null}
    </div>
  );
}

function CapacityGrid({ data, canSet, teamId }: { data: TeamFigures; canSet: boolean; teamId: string }) {
  const t = useTranslations("TeamFigures.capacity");
  const minutes = useMinutes();
  const save = useSetTeamCapacity(teamId);
  const [member, setMember] = useState("");
  const [date, setDate] = useState(getPlannerToday());
  const [value, setValue] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The member's current generation is served with the workload and capacity rows; never guessed.
    const generation = data.members.find((row) => row.accessId === member)?.generation;
    if (!member || generation === undefined) {
      toast({ title: t("needsRow"), tone: "warning" });
      return;
    }
    save.mutate(
      { accessId: member, generation, date, availableMinutes: value.trim() === "" ? null : Number(value) },
      { onSuccess: () => toast({ title: t("saved") }), onError: () => toast({ title: t("failed"), tone: "danger" }) },
    );
  };
  const memberRows = data.members.map((row) => [row.accessId, row.name] as const);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("title")}</h3>
      {(data.capacity ?? []).length === 0 ? <p className="text-xs text-fg-secondary">{t("none")}</p> : (
        <ul className="grid gap-1 sm:grid-cols-2">
          {(data.capacity ?? []).slice(0, 40).map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2 rounded-row bg-subtle px-3 py-1.5 text-xs">
              <bdi>{row.memberName}</bdi>
              <span dir="ltr">{row.date}</span>
              <span className="font-bold tabular">{minutes(row.availableMinutes)}</span>
            </li>
          ))}
        </ul>
      )}
      {canSet ? (
        <form method="post" onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <Field className="min-w-40 flex-1">
            <FieldLabel>{t("member")}</FieldLabel>
            <Select value={member} onValueChange={setMember} placeholder={t("pick")}>
              {memberRows.map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  <bdi>{name}</bdi>
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t("date")}</FieldLabel>
            <Input type="date" dir="ltr" value={date} onChange={(event) => setDate(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("minutes")}</FieldLabel>
            <Input type="number" inputMode="numeric" dir="ltr" min={0} max={1440} value={value} onChange={(event) => setValue(event.target.value)} />
            <FieldDescription>{t("hint")}</FieldDescription>
          </Field>
          <Button type="submit" size="sm" disabled={save.isPending || !member || !date}>
            {t("save")}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

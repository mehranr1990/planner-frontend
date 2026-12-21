"use client";

import { ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState, type FormEvent } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import { useProjectMembers, useProjectTasks } from "@/data/project-queries";
import { useProjectAllocations } from "@/data/project-work-queries";
import { addDaysToDay, dayToLocalDate, localDateToDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { cn } from "@/lib/cn";
import { useProjectFormat } from "../format";
import { useProject } from "../project-gate";
import { ProjectPageHeader } from "../project-page-header";
import { useWorkError } from "../work/task-work-panels";

/*
 * PRJ-5 · Project workload from the server's own figures (GET workload) and the explicit work allocations
 * (POST/PUT work-allocations): who is planned for how many minutes on which day, per task. Nothing is
 * estimated or spread in the browser. A capacity the server does not know reads "Unknown" (never 0) and its
 * over-allocation is then unknown too. Allocating needs a live assignment of that member on the task (the
 * server checks); the daily-capacity configuration is deliberately not part of this screen.
 */

const DAYS = 7;

export function AllocationWorkload() {
  const t = useTranslations("ProjectWork.workload");
  const format = useProjectFormat();
  const message = useWorkError();
  const { project, capabilities } = useProject();
  const [start, setStart] = useState(() => getPlannerToday());
  const range = useMemo(() => ({ from: start, to: addDaysToDay(start, DAYS - 1) }), [start]);
  const days = useMemo(() => Array.from({ length: DAYS }, (_, index) => addDaysToDay(start, index)), [start]);
  const { allocations, workload, save } = useProjectAllocations(project.id, range);
  const members = useProjectMembers(project.id);
  const tasks = useProjectTasks(project.id, {});
  const [taskId, setTaskId] = useState("");
  const [accessId, setAccessId] = useState("");
  const [day, setDay] = useState(start);
  const [minutes, setMinutes] = useState("60");
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const canPlan = capabilities.editTasks;

  const minutesText = (value: number | null) => (value === null ? t("unknown") : t("hm", { h: format.number(Math.floor(value / 60)), m: format.number(value % 60) }));
  const rows = workload.data ?? [];
  const people = [...new Map(rows.map((row) => [row.accessId, row.person])).entries()];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = Number(minutes);
    if (!taskId || !accessId || !Number.isInteger(value) || value < 0 || value > 1440 || save.isPending) return;
    setError(null);
    const existing = (allocations.data ?? []).find((item) => item.taskId === taskId && item.person?.id === accessId && item.date === day);
    save.mutate(
      { id: existing?.id, taskId, accessId, date: day, plannedMinutes: value },
      {
        onSuccess: () => toast({ title: existing ? t("updated") : t("saved") }),
        onError: (caught) => setError(caught instanceof Error && caught.message === "no-assignment" ? t("noAssignment") : message(caught)),
      },
    );
  };

  const header = <ProjectPageHeader module="workload" title={t("title")} />;
  if (workload.isPending) return (<>{header}<AccessLoading /></>);
  if (workload.isError)
    return (
      <>
        {header}
        <InlineAlert tone="warning" title={message(workload.error)} action={<InlineAlertAction onClick={() => void workload.refetch()}>{t("retry")}</InlineAlertAction>} />
      </>
    );
  if (workload.data === null)
    return (
      <>
        {header}
        <InlineAlert tone="info" title={t("notServed")} />
      </>
    );

  return (
    <>
      {header}
      <p className="text-xs font-medium text-fg-secondary">{t("basis")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="icon" aria-label={t("previous")} onClick={() => setStart(addDaysToDay(start, -DAYS))}>
          <Icon icon={ChevronLeft} size={16} className="rtl:rotate-180" />
        </Button>
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="secondary">
              {format.range(range.from, range.to)}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto" data-scope="project">
            <DatePicker title={t("from")} defaultValue={dayToLocalDate(start)} onConfirm={(picked) => (setStart(localDateToDay(picked)), setPickerOpen(false))} />
          </PopoverContent>
        </Popover>
        <Button type="button" variant="secondary" size="icon" aria-label={t("next")} onClick={() => setStart(addDaysToDay(start, DAYS))}>
          <Icon icon={ChevronRight} size={16} className="rtl:rotate-180" />
        </Button>
      </div>

      {people.length === 0 ? (
        <p className="rounded-[28px] bg-surface p-4 text-sm text-fg-secondary">{t("empty")}</p>
      ) : (
        <div className="overflow-x-auto rounded-[28px] bg-surface p-3">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t("title")}</caption>
            <thead className="text-xs font-semibold text-fg-muted">
              <tr>
                <th scope="col" className="pb-2 text-start">{t("member")}</th>
                {days.map((value) => (
                  <th key={value} scope="col" className="pb-2 text-end">
                    {format.day(value)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map(([id, person]) => (
                <tr key={id} className="border-t border-line align-top">
                  <th scope="row" className="py-2 pe-3 text-start font-semibold">
                    <bdi>{person?.name || t("someone")}</bdi>
                  </th>
                  {days.map((value) => {
                    const cell = rows.find((row) => row.accessId === id && row.date === value);
                    const over = cell?.overbookedMinutes !== null && (cell?.overbookedMinutes ?? 0) > 0;
                    return (
                      <td key={value} className={cn("py-2 text-end tabular", over && "font-bold text-danger-text")}>
                        <span>{cell ? minutesText(cell.allocatedMinutes) : "—"}</span>
                        {cell ? (
                          <span className="block text-xs font-medium text-fg-secondary">
                            {t("capacity", { value: minutesText(cell.capacityMinutes) })}
                            {over ? (
                              <span className="ms-1 inline-flex items-center gap-0.5 text-danger-text">
                                <Icon icon={TriangleAlert} size={12} />
                                {t("over", { value: minutesText(cell.overbookedMinutes) })}
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section aria-label={t("allocations")} className="flex flex-col gap-3 rounded-[28px] bg-surface p-4">
        <h2 className="text-sm font-bold text-fg">{t("allocations")}</h2>
        {allocations.isError ? <InlineAlert tone="warning" title={message(allocations.error)} /> : null}
        {allocations.data?.length === 0 ? <p className="text-sm text-fg-muted">{t("noAllocations")}</p> : null}
        <ul className="flex flex-col gap-1">
          {allocations.data?.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-row px-2 py-1.5 hover:bg-subtle">
              <span className="text-sm text-fg">
                <bdi>{(tasks.data?.tasks ?? []).find((task) => task.id === item.taskId)?.title ?? t("aTask")}</bdi>
                <span className="block text-xs text-fg-secondary">
                  <bdi>{item.person?.name ?? t("someone")}</bdi> · {format.day(item.date)}
                </span>
              </span>
              <span className="text-sm font-semibold text-fg tabular">{minutesText(item.plannedMinutes)}</span>
            </li>
          ))}
        </ul>
        {canPlan ? (
          <form method="post" className="flex flex-col gap-3 border-t border-line pt-3" onSubmit={submit} noValidate>
            <h3 className="text-xs font-bold text-fg-secondary">{t("plan")}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <Select value={taskId || undefined} onValueChange={setTaskId} aria-label={t("task")} placeholder={t("task")}>
                {(tasks.data?.tasks ?? []).map((task) => (
                  <SelectItem key={task.id} value={task.id}>
                    <bdi>{task.title}</bdi>
                  </SelectItem>
                ))}
              </Select>
              <Select value={accessId || undefined} onValueChange={setAccessId} aria-label={t("member")} placeholder={t("member")}>
                {(members.data ?? []).map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    <bdi>{person.name}</bdi>
                  </SelectItem>
                ))}
              </Select>
              <Select value={day} onValueChange={setDay} aria-label={t("day")}>
                {days.map((value) => (
                  <SelectItem key={value} value={value}>
                    {format.day(value)} · {t(`weekday.${weekdayOfDay(value)}`)}
                  </SelectItem>
                ))}
              </Select>
              <Input type="number" inputMode="numeric" min={0} max={1440} dir="ltr" value={minutes} aria-label={t("minutes")} onChange={(event) => setMinutes(event.target.value)} />
            </div>
            <p className="text-xs font-medium text-fg-secondary">{t("planNote")}</p>
            {error ? <InlineAlert tone="danger" title={error} /> : null}
            <Button type="submit" className="self-start" disabled={!taskId || !accessId || save.isPending}>
              {t("save")}
            </Button>
          </form>
        ) : null}
      </section>
    </>
  );
}


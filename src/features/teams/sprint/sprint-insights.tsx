"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { usePlanHistory, usePointCapacity, useSetPointCapacity, useSprintVelocity } from "@/data/team-work-queries";
import { useProjectFormat } from "@/features/projects/format";
import { useWorkError } from "@/features/projects/work/task-work-panels";
import { changedFieldsText, useRecordedActionLabel } from "../shared/recorded-action";
import { useTeam } from "../team-gate";

/*
 * P05 · TM-1 / TM-2 · the sprint's server figures: point capacity (editable by work managers, points teams only),
 * the plan's recorded history and velocity per closed sprint. A figure the server does not know reads "—" or
 * "No recorded evidence", never 0. Hours-based teams do not get a points capacity.
 */

const DASH = "—";

export function SprintCapacityCard({ sprintId }: { sprintId: string }) {
  const t = useTranslations("Sprint.insights.capacity");
  const tCommon = useTranslations("Common");
  const format = useProjectFormat();
  const message = useWorkError();
  const { team, capabilities } = useTeam();
  const query = usePointCapacity(team.id, sprintId);
  const save = useSetPointCapacity(team.id, sprintId);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (query.isPending) return <Skeleton className="h-24 rounded-card" />;
  if (query.isError || !query.data) return <InlineAlert tone="warning" title={message(query.error)} />;
  const data = query.data;
  const parsed = text.trim() === "" ? null : Number(text);
  const invalidValue = parsed !== null && (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000);
  const unchanged = parsed === data.capacityPoints;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (invalidValue || unchanged || save.isPending) return;
    setError(null);
    save.mutate(parsed, {
      onSuccess: () => {
        setOpen(false);
        void query.refetch();
      },
      onError: (caught) => setError(message(caught)),
    });
  };
  return (
    <section aria-label={t("title")} className="flex flex-col gap-3 rounded-card bg-surface p-4">
      <div className="flex items-center gap-2">
        <h2 className="type-title min-w-0 flex-1 text-fg">{t("title")}</h2>
        {capabilities.editPlanning ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              setText(data.capacityPoints === null ? "" : String(data.capacityPoints));
              setError(null);
              setOpen(true);
            }}
          >
            {t("edit")}
          </Button>
        ) : null}
      </div>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <div className="flex flex-col">
          <dt className="text-xs font-medium text-fg-secondary">{t("capacity")}</dt>
          <dd className="font-bold text-fg tabular">{data.capacityPoints === null ? DASH : format.number(data.capacityPoints)}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-xs font-medium text-fg-secondary">{t("committed")}</dt>
          <dd className="font-bold text-fg tabular">{format.number(data.committedPoints)}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-xs font-medium text-fg-secondary">{t("remaining")}</dt>
          <dd className="font-bold text-fg tabular">{data.remainingPoints === null ? DASH : format.number(data.remainingPoints)}</dd>
        </div>
      </dl>
      {data.capacityPoints === null ? <p className="text-xs font-medium text-fg-secondary">{t("notSet")}</p> : null}
      {data.unestimatedTasks > 0 ? <p className="text-xs font-medium text-fg-secondary">{t("unestimated", { n: format.number(data.unestimatedTasks) })}</p> : null}
      {open ? (
        <Dialog open onOpenChange={(next) => (next || save.isPending ? undefined : setOpen(false))}>
          <DialogContent title={t("editTitle")} size="sm" data-scope="team">
            <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
              <Input inputMode="numeric" value={text} aria-label={t("capacity")} aria-invalid={invalidValue || undefined} autoFocus onChange={(event) => setText(event.target.value)} />
              <p className="text-xs font-medium text-fg-secondary">{invalidValue ? t("invalid") : t("hint")}</p>
              {error ? <InlineAlert tone="danger" title={error} /> : null}
              <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={save.isPending}>
                  {tCommon("cancel")}
                </Button>
                <Button type="submit" disabled={invalidValue || unchanged || save.isPending}>
                  {tCommon("save")}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

/** What was recorded for the sprint's plan (newest first): who, when and what kind of change; the server keeps no more. */
export function SprintHistoryCard({ sprintId }: { sprintId: string }) {
  const t = useTranslations("Sprint.insights.history");
  const format = useProjectFormat();
  const message = useWorkError();
  const label = useRecordedActionLabel();
  const { team } = useTeam();
  const query = usePlanHistory(team.id, sprintId);
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 rounded-card bg-surface p-4">
      <h2 className="type-title text-fg">{t("title")}</h2>
      {query.isPending ? <Skeleton className="h-16 rounded-row" /> : null}
      {query.isError ? <InlineAlert tone="warning" title={message(query.error)} /> : null}
      {query.data && query.data.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      {query.data && query.data.length > 0 ? (
        <ul className="flex flex-col divide-y divide-hairline">
          {query.data.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-0.5 py-2 text-sm text-fg">
              <span className="font-semibold">
                <bdi>{label(entry.action)}</bdi>
              </span>
              <span className="text-xs text-fg-secondary">
                <bdi>{entry.actor?.name || t("someone")}</bdi> · {format.relative(entry.at)}
                {entry.changedFields.length > 0 ? (
                  <>
                    {" · "}
                    <bdi>{changedFieldsText(entry.changedFields)}</bdi>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Completed points per closed sprint, as the server recorded them; a sprint without evidence says so. */
export function SprintVelocityCard() {
  const t = useTranslations("Sprint.insights.velocity");
  const format = useProjectFormat();
  const message = useWorkError();
  const { team } = useTeam();
  const query = useSprintVelocity(team.id, true);
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 rounded-card bg-surface p-4">
      <h2 className="type-title text-fg">{t("title")}</h2>
      <p className="text-xs font-medium text-fg-secondary">{t("basis")}</p>
      {query.isPending ? <Skeleton className="h-16 rounded-row" /> : null}
      {query.isError ? <InlineAlert tone="warning" title={message(query.error)} /> : null}
      {query.data && query.data.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      {query.data && query.data.length > 0 ? (
        <ul className="flex flex-col divide-y divide-hairline">
          {query.data.map((entry) => (
            <li key={entry.planId} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm text-fg">
              <span className="font-bold tabular">{entry.known && entry.completedPoints !== null ? t("points", { n: format.number(entry.completedPoints) }) : t("unknown")}</span>
              {entry.known && entry.completedTasks !== null ? <span className="text-xs text-fg-secondary">{t("tasks", { n: format.number(entry.completedTasks) })}</span> : null}
              {entry.known && entry.unestimatedTasks ? <span className="text-xs text-fg-secondary">{t("unestimated", { n: format.number(entry.unestimatedTasks) })}</span> : null}
              {entry.closedAt ? <span className="text-xs text-fg-muted">{format.relative(entry.closedAt)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

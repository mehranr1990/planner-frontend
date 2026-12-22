"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useRecordedActivity } from "@/data/team-work-queries";
import { useProjectFormat } from "@/features/projects/format";
import { useWorkError } from "@/features/projects/work/task-work-panels";
import { changedFieldsText, useRecordedActionLabel } from "../shared/recorded-action";

/*
 * P05 · TM-2 · the server's recorded activity for the Team (who did what kind of change and when), newest first,
 * filtered by action and paged by the server's cursor. It records metadata only (never content), and what the
 * viewer may not see is simply not there. Live mode only.
 */

const ALL = "all";
/** Actions the filter offers; the server accepts any recorded action name. */
const FILTERS = ["team.task.update", "team.task.create", "team.plan.create", "team.plan.update", "team.plan.capacity", "team.meeting.create", "team.meeting.agenda", "team.timeoff.create", "team.timeoff.edit", "team.goal.update"] as const;

function ActivityPage({ teamId, action, after }: { teamId: string; action: string; after: string | undefined }) {
  const t = useTranslations("Team.recorded");
  const format = useProjectFormat();
  const message = useWorkError();
  const label = useRecordedActionLabel();
  const query = useRecordedActivity(teamId, action, after);
  const [more, setMore] = useState(false);
  if (query.isPending) return <Skeleton className="h-16 rounded-row" />;
  if (query.isError || !query.data) return <InlineAlert tone="warning" title={message(query.error)} />;
  const data = query.data;
  return (
    <>
      {data.items.length === 0 && after === undefined ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <ul className="flex flex-col divide-y divide-hairline">
        {data.items.map((entry) => (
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
      {data.nextCursor && !more ? (
        <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setMore(true)}>
          {t("more")}
        </Button>
      ) : null}
      {data.nextCursor && more ? <ActivityPage teamId={teamId} action={action} after={data.nextCursor} /> : null}
    </>
  );
}

export function RecordedActivityButton({ teamId }: { teamId: string }) {
  const t = useTranslations("Team.recorded");
  const label = useRecordedActionLabel();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState(ALL);
  return (
    <>
      <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setOpen(true)}>
        {t("open")}
      </Button>
      {open ? (
        <Dialog open onOpenChange={(next) => (next ? undefined : setOpen(false))}>
          <DialogContent title={t("title")} size="lg" data-scope="team">
            <div className="flex flex-col gap-3">
              <p className="text-xs font-medium text-fg-secondary">{t("basis")}</p>
              <Select aria-label={t("filter")} value={action} onValueChange={setAction}>
                <SelectItem value={ALL}>{t("allActions")}</SelectItem>
                {FILTERS.map((name) => (
                  <SelectItem key={name} value={name}>
                    {label(name)}
                  </SelectItem>
                ))}
              </Select>
              <ActivityPage key={action} teamId={teamId} action={action === ALL ? "" : action} after={undefined} />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

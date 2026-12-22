"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { teamTaskPriorities, type TeamTask, type TeamTaskPriority } from "@/data/team-domain";
import { useTeamTasks } from "@/data/team-queries";
import type { TeamTaskEditing } from "@/data/team-work-domain";
import { useTeamTaskFieldActions } from "@/data/team-work-queries";
import { useProjectFormat } from "@/features/projects/format";
import { TaskDatesDialog } from "@/features/projects/milestones/structure-dialogs";
import { useWorkError } from "@/features/projects/work/task-work-panels";
import { useTeam } from "../team-gate";

/*
 * P05 · TM-1 · what a Team task drawer can change. Every control is a real server save (the repository reads the
 * revision of the exact resource it writes), reports the reason on failure and never claims success first.
 * Controls appear only for what the server's capabilities allow (`task.update`, `work.manage`); Viewers read.
 * Estimates are minutes under the hood; points exist only when the team estimates in points; an unset value
 * reads "—", never 0. Team task comments stay out of scope.
 */

const NONE = "none";

/** Rename: one field, one save. */
export function RenameTask({ task }: { task: TeamTask }) {
  const t = useTranslations("TeamTask.edit");
  const tCommon = useTranslations("Common");
  const { team } = useTeam();
  const message = useWorkError();
  const actions = useTeamTaskFieldActions(team.id, task.id);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [error, setError] = useState<string | null>(null);
  const unchanged = title.trim() === task.title;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || unchanged || actions.update.isPending) return;
    setError(null);
    actions.update.mutate({ title }, { onSuccess: () => setOpen(false), onError: (caught) => setError(message(caught)) });
  };
  return (
    <>
      <Button type="button" size="icon" variant="ghost" aria-label={t("rename")} onClick={() => { setTitle(task.title); setError(null); setOpen(true); }}>
        <Icon icon={Pencil} size={16} />
      </Button>
      {open ? (
        <Dialog open onOpenChange={(next) => (next || actions.update.isPending ? undefined : setOpen(false))}>
          <DialogContent title={t("renameTitle")} size="md" data-scope="team">
            <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
              <Input dir="auto" value={title} maxLength={300} aria-label={t("titleLabel")} autoFocus onChange={(event) => setTitle(event.target.value)} />
              {error ? <InlineAlert tone="danger" title={error} /> : null}
              <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={actions.update.isPending}>
                  {tCommon("cancel")}
                </Button>
                <Button type="submit" disabled={!title.trim() || unchanged || actions.update.isPending}>
                  {tCommon("save")}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

/** Priority: a select; "No priority" clears it. */
export function PriorityControl({ task, canEdit }: { task: TeamTask; canEdit: boolean }) {
  const t = useTranslations("TeamTask.edit");
  const tWork = useTranslations("TeamWork");
  const { team } = useTeam();
  const message = useWorkError();
  const actions = useTeamTaskFieldActions(team.id, task.id);
  const [error, setError] = useState<string | null>(null);
  const label = task.priority ? tWork(`priority.${task.priority}`) : t("noPriority");
  if (!canEdit) return <>{label}</>;
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <Select
        aria-label={t("priority")}
        value={task.priority ?? NONE}
        disabled={actions.update.isPending}
        onValueChange={(value) => {
          setError(null);
          actions.update.mutate({ priority: value === NONE ? null : (value as TeamTaskPriority) }, { onError: (caught) => setError(message(caught)) });
        }}
      >
        <SelectItem value={NONE}>{t("noPriority")}</SelectItem>
        {teamTaskPriorities.map((priority) => (
          <SelectItem key={priority} value={priority}>
            {tWork(`priority.${priority}`)}
          </SelectItem>
        ))}
      </Select>
      {error ? <span role="alert" className="text-xs text-danger-text">{error}</span> : null}
    </span>
  );
}

/** Dates: start and due in one schedule write (the project's dialog, Team tint). */
export function DatesEditor({ task, editing }: { task: TeamTask; editing: TeamTaskEditing }) {
  const t = useTranslations("TeamTask.edit");
  const { team } = useTeam();
  const actions = useTeamTaskFieldActions(team.id, task.id);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        {t("changeDates")}
      </Button>
      {open ? (
        <TaskDatesDialog
          scope="team"
          start={editing.schedule.start}
          due={editing.schedule.due}
          onClose={() => setOpen(false)}
          onSave={(next) => actions.schedule.mutateAsync(next)}
        />
      ) : null}
    </>
  );
}

/** Estimate (hours) or story points (whole numbers) depending on the team's unit; blank clears it. */
export function EstimateEditor({ task, editing }: { task: TeamTask; editing: TeamTaskEditing }) {
  const t = useTranslations("TeamTask.edit");
  const tCommon = useTranslations("Common");
  const { team } = useTeam();
  const message = useWorkError();
  const actions = useTeamTaskFieldActions(team.id, task.id);
  const points = editing.unit === "points";
  const current = points ? editing.points : task.estimateHours;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pending = actions.estimate.isPending || actions.points.isPending;
  const parsed = text.trim() === "" ? null : Number(text.replace(",", "."));
  const invalidValue = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || (points && !Number.isInteger(parsed)));
  const unchanged = parsed === current;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (invalidValue || unchanged || pending) return;
    setError(null);
    const options = { onSuccess: () => setOpen(false), onError: (caught: unknown) => setError(message(caught)) };
    if (points) actions.points.mutate(parsed, options);
    else actions.estimate.mutate(parsed, options);
  };
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => { setText(current === null ? "" : String(current)); setError(null); setOpen(true); }}>
        {points ? t("changePoints") : t("changeEstimate")}
      </Button>
      {open ? (
        <Dialog open onOpenChange={(next) => (next || pending ? undefined : setOpen(false))}>
          <DialogContent title={points ? t("pointsTitle") : t("estimateTitle")} size="sm" data-scope="team">
            <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
              <Input
                inputMode={points ? "numeric" : "decimal"}
                value={text}
                aria-label={points ? t("pointsLabel") : t("estimateLabel")}
                aria-invalid={invalidValue || undefined}
                autoFocus
                onChange={(event) => setText(event.target.value)}
              />
              <p className="text-xs font-medium text-fg-secondary">{invalidValue ? (points ? t("pointsInvalid") : t("estimateInvalid")) : points ? t("pointsHint") : t("estimateHint")}</p>
              {error ? <InlineAlert tone="danger" title={error} /> : null}
              <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={pending}>
                  {tCommon("cancel")}
                </Button>
                <Button type="submit" disabled={invalidValue || unchanged || pending}>
                  {tCommon("save")}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

/** Checklist: add, tick, remove (task.update); read-only otherwise. */
export function TeamChecklistPanel({ task, editing }: { task: TeamTask; editing: TeamTaskEditing }) {
  const t = useTranslations("TeamTask.edit.checklist");
  const format = useProjectFormat();
  const message = useWorkError();
  const { team } = useTeam();
  const actions = useTeamTaskFieldActions(team.id, task.id);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const canEdit = editing.can.edit;
  const fail = (caught: unknown) => setError(message(caught));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (!name || actions.addItem.isPending) return;
    setError(null);
    actions.addItem.mutate(name, { onSuccess: () => setTitle(""), onError: fail });
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-bold text-fg-secondary">{t("progress", { done: format.number(editing.checklist.done), total: format.number(editing.checklist.total) })}</p>
      {editing.checklist.items.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-1">
        {editing.checklist.items.map((item) => (
          <li key={item.id} className="flex items-center gap-1">
            <Checkbox
              checked={item.completed}
              disabled={!canEdit || actions.setItem.isPending}
              label={<bdi className={item.completed ? "text-fg-muted line-through" : undefined}>{item.title}</bdi>}
              wrapperClassName="min-h-10 min-w-0 flex-1"
              onCheckedChange={(checked) => actions.setItem.mutate({ itemId: item.id, patch: { completed: checked === true } }, { onError: fail })}
            />
            {canEdit ? (
              <Button type="button" size="icon" variant="ghost" aria-label={t("remove", { title: item.title })} onClick={() => actions.removeItem.mutate(item.id, { onError: fail })}>
                <Icon icon={Trash2} size={16} />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <form method="post" className="flex items-center gap-2" onSubmit={submit}>
          <Input dir="auto" value={title} maxLength={300} placeholder={t("placeholder")} aria-label={t("placeholder")} onChange={(event) => setTitle(event.target.value)} />
          <Button type="submit" disabled={!title.trim() || actions.addItem.isPending}>
            {t("add")}
          </Button>
        </form>
      ) : null}
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </div>
  );
}

/** "Needs": the tasks this one waits for (finish-to-start). Adding and retiring need `work.manage`. */
export function NeedsSection({ task, editing }: { task: TeamTask; editing: TeamTaskEditing }) {
  const t = useTranslations("TeamTask.edit.needs");
  const tWork = useTranslations("TeamWork");
  const message = useWorkError();
  const { team } = useTeam();
  const actions = useTeamTaskFieldActions(team.id, task.id);
  const candidates = useTeamTasks(team.id, { includeProjects: false });
  const [pick, setPick] = useState<string>(NONE);
  const [error, setError] = useState<string | null>(null);
  const taken = new Set(editing.needs.map((need) => need.taskId));
  const options = (candidates.data ?? []).filter((entry) => entry.id !== task.id && !taken.has(entry.id) && entry.source.kind === "team");
  const canManage = editing.can.dependencies;
  if (!canManage && editing.needs.length === 0) return null;
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 rounded-row bg-surface px-3.5 py-3">
      <h3 className="text-xs font-bold text-fg-secondary">{t("title")}</h3>
      {editing.needs.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-1">
        {editing.needs.map((need) => (
          <li key={need.id} className="flex items-center gap-2 text-sm text-fg">
            <span className="min-w-0 flex-1 truncate">
              <bdi>{need.title || t("unknown")}</bdi>
              {need.status ? <span className="text-fg-secondary"> · {tWork(`status.${need.status}`)}</span> : null}
            </span>
            {canManage ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={actions.retireNeed.isPending}
                aria-label={t("retire", { title: need.title || t("unknown") })}
                onClick={() => {
                  setError(null);
                  actions.retireNeed.mutate(need.id, { onSuccess: () => toast({ title: t("retired") }), onError: (caught) => setError(message(caught)) });
                }}
              >
                {t("retireAction")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Select aria-label={t("pick")} value={pick} onValueChange={setPick} placeholder={t("pick")}>
              <SelectItem value={NONE}>{t("pick")}</SelectItem>
              {options.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  <bdi>{entry.title}</bdi>
                </SelectItem>
              ))}
            </Select>
          </div>
          <Button
            type="button"
            disabled={pick === NONE || actions.addNeed.isPending}
            onClick={() => {
              setError(null);
              actions.addNeed.mutate(pick, { onSuccess: () => { setPick(NONE); toast({ title: t("added") }); }, onError: (caught) => setError(message(caught)) });
            }}
          >
            {t("add")}
          </Button>
        </div>
      ) : null}
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </section>
  );
}

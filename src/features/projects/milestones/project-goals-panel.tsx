"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { ProjectGoal, ProjectGoalStatus } from "@/data/personal-services";
import { useProjectGoalActions, useProjectGoals } from "@/data/personal-services-queries";
import { useProjectMilestones } from "@/data/project-queries";
import { RecordFiles } from "../files/record-files";
import { useProjectFormat } from "../format";
import { useProject } from "../project-gate";

/*
 * FND-6 · Project goals (Milestones page). Progress is the number the goal's editor saved on the server
 * (0–100); no figure is derived from tasks here. The milestone link and status follow the server. Goal
 * management is the server's `goal.manage` rule: a refusal is reported. Task links are P04.
 */
const STATUSES: readonly ProjectGoalStatus[] = ["PLANNED", "ACTIVE", "PAUSED", "COMPLETED", "ABANDONED"];

export function ProjectGoalsPanel() {
  const t = useTranslations("ProjectGoals");
  const { project } = useProject();
  const goals = useProjectGoals(project.id);
  const format = useProjectFormat();
  const [editing, setEditing] = useState<ProjectGoal | "new" | null>(null);
  // A viewer the server does not let read goals simply sees no panel.
  if (goals.isError) return null;
  if (!goals.data) return null;
  return (
    <section aria-labelledby="project-goals" className="flex flex-col gap-3 rounded-[28px] bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="project-goals" className="text-sm font-bold text-fg">
          {t("title")}
        </h2>
        <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
          {t("new")}
        </Button>
      </div>
      {goals.data.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {goals.data.map((goal) => (
          <li key={goal.id} className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <bdi className="truncate text-sm font-bold text-fg">{goal.title}</bdi>
              <span className="text-xs text-fg-secondary">
                {t(`status.${goal.status}`)} · {t(`horizon.${goal.horizon}`)}
              </span>
            </span>
            <span className="text-sm font-bold text-fg tabular">{format.percent(goal.progress)}</span>
            <Button size="sm" variant="ghost" onClick={() => setEditing(goal)}>
              {t("edit")}
            </Button>
            <div className="w-full empty:hidden">
              <RecordFiles target={{ kind: "GOAL", id: goal.id }} />
            </div>
          </li>
        ))}
      </ul>
      {editing ? <GoalDialog goal={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </section>
  );
}

function GoalDialog({ goal, onClose }: { goal: ProjectGoal | null; onClose: () => void }) {
  const t = useTranslations("ProjectGoals");
  const { project } = useProject();
  const actions = useProjectGoalActions(project.id);
  const milestones = useProjectMilestones(project.id);
  const [title, setTitle] = useState(goal?.title ?? "");
  const [horizon, setHorizon] = useState<"SHORT_TERM" | "LONG_TERM">(goal?.horizon ?? "SHORT_TERM");
  const [description, setDescription] = useState(goal?.description ?? "");
  const [status, setStatus] = useState<ProjectGoalStatus>(goal?.status ?? "PLANNED");
  const [progress, setProgress] = useState(String(goal?.progress ?? 0));
  const [milestone, setMilestone] = useState(goal?.milestoneId ?? "none");
  const [failed, setFailed] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailed(false);
    try {
      const milestoneId = milestone === "none" ? null : milestone;
      if (!goal) {
        await actions.create.mutateAsync({ title, horizon, description, milestoneId });
      } else {
        await actions.update.mutateAsync({ goalId: goal.id, patch: { title, status, progress: Number(progress) } });
        if ((goal.milestoneId ?? null) !== milestoneId) await actions.setMilestone.mutateAsync({ goalId: goal.id, milestoneId });
      }
      toast({ title: t("saved") });
      onClose();
    } catch {
      setFailed(true);
    }
  };
  const busy = actions.create.isPending || actions.update.isPending || actions.setMilestone.isPending;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent title={goal ? t("editTitle") : t("new")} size="sm" data-scope="project">
        <form method="post" onSubmit={submit} className="flex flex-col gap-3">
          <Field>
            <FieldLabel>{t("goalTitle")}</FieldLabel>
            <Input value={title} maxLength={300} autoFocus onChange={(event) => setTitle(event.target.value)} />
          </Field>
          {!goal ? (
            <>
              <Field>
                <FieldLabel>{t("horizonLabel")}</FieldLabel>
                <Select value={horizon} onValueChange={(value) => setHorizon(value as "SHORT_TERM" | "LONG_TERM")}>
                  <SelectItem value="SHORT_TERM">{t("horizon.SHORT_TERM")}</SelectItem>
                  <SelectItem value="LONG_TERM">{t("horizon.LONG_TERM")}</SelectItem>
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t("description")}</FieldLabel>
                <Input value={description} maxLength={10000} onChange={(event) => setDescription(event.target.value)} />
              </Field>
            </>
          ) : (
            <>
              <Field>
                <FieldLabel>{t("statusLabel")}</FieldLabel>
                <Select value={status} onValueChange={(value) => setStatus(value as ProjectGoalStatus)}>
                  {STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`status.${value}`)}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t("progress")}</FieldLabel>
                <Input type="number" inputMode="decimal" dir="ltr" min={0} max={100} step="any" value={progress} onChange={(event) => setProgress(event.target.value)} />
                <FieldDescription>{t("progressHint")}</FieldDescription>
              </Field>
            </>
          )}
          <Field>
            <FieldLabel>{t("milestone")}</FieldLabel>
            <Select value={milestone} onValueChange={setMilestone}>
              <SelectItem value="none">{t("noMilestone")}</SelectItem>
              {(milestones.data ?? []).map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  <bdi>{item.title}</bdi>
                </SelectItem>
              ))}
            </Select>
          </Field>
          {failed ? <InlineAlert tone="danger" title={t("failed")} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={busy || !title.trim()}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}


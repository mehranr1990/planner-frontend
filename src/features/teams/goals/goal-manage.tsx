"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { TeamGoal } from "@/data/team-domain";
import type { TeamCheckinEntry } from "@/data/team-repositories";
import { useTeamGoalActions, useTeamTasks } from "@/data/team-queries";
import { useProjectFormat } from "@/features/projects/format";
import { useTeam } from "../team-gate";

/*
 * FND-6 · Team goal management (Lead+): complete / abandon / reopen, key results (add, rename, retarget,
 * archive), each key result's check-in history, and linking a team task. Every number shown comes from the
 * server; a Tasks key result is computed by the server and is never edited by hand. A refusal is reported,
 * the buttons are not hidden to fake a permission the server may still deny.
 */
export function GoalManage({ goal }: { goal: TeamGoal }) {
  const t = useTranslations("TeamGoals.manage");
  const { team } = useTeam();
  const actions = useTeamGoalActions(team.id);
  const tasks = useTeamTasks(team.id);
  const format = useProjectFormat();
  const [adding, setAdding] = useState(false);
  const [history, setHistory] = useState<{ id: string; rows: readonly TeamCheckinEntry[] } | null>(null);
  const [linkTask, setLinkTask] = useState("");
  const fail = () => toast({ title: t("failed"), tone: "danger" });
  const archived = goal.lifecycle === "archived";

  return (
    <section aria-label={t("title")} className="flex flex-col gap-3 border-t border-line pt-3">
      <h3 className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("title")}</h3>
      <div className="flex flex-wrap gap-2">
        {archived ? (
          <Button size="sm" variant="secondary" disabled={actions.setStatus.isPending} onClick={() => actions.setStatus.mutate({ goalId: goal.id, status: "ACTIVE" }, { onSuccess: () => toast({ title: t("reopened") }), onError: fail })}>
            {t("reopen")}
          </Button>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={actions.setStatus.isPending} onClick={() => actions.setStatus.mutate({ goalId: goal.id, status: "COMPLETED" }, { onSuccess: () => toast({ title: t("completed") }), onError: fail })}>
              {t("complete")}
            </Button>
            <ConfirmDialog
              tone="destructive"
              title={t("abandonTitle")}
              description={t("abandonBody")}
              confirmLabel={t("abandon")}
              onConfirm={() => actions.setStatus.mutateAsync({ goalId: goal.id, status: "ABANDONED" }).then(() => toast({ title: t("abandoned") }), (error: unknown) => { fail(); throw error; })}
              trigger={
                <Button size="sm" variant="ghost" className="text-danger-text">
                  {t("abandon")}
                </Button>
              }
            />
            <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
              {t("addKr")}
            </Button>
          </>
        )}
      </div>
      {goal.keyResults.length > 0 && !archived ? (
        <ul className="flex flex-col gap-1.5">
          {goal.keyResults.map((kr) => (
            <li key={kr.id} className="flex flex-col gap-1 rounded-row bg-subtle px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <bdi className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{kr.title}</bdi>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={history?.id === kr.id}
                  onClick={() => (history?.id === kr.id ? setHistory(null) : void actions.history(goal.id, kr.id).then((rows) => setHistory({ id: kr.id, rows }), fail))}
                >
                  {t("history")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => actions.editKeyResult.mutate({ goalId: goal.id, keyResultId: kr.id, patch: { archived: true } }, { onSuccess: () => toast({ title: t("krArchived") }), onError: fail })}>
                  {t("archiveKr")}
                </Button>
              </div>
              {history?.id === kr.id ? (
                history.rows.length === 0 ? (
                  <p className="text-xs text-fg-secondary">{t("noHistory")}</p>
                ) : (
                  <ul className="text-xs text-fg-secondary" aria-label={t("history")}>
                    {history.rows.map((row) => (
                      <li key={row.id}>
                        <bdi dir="ltr">{row.value}</bdi> · {format.relative(row.at)}
                        {row.by ? ` · ${row.by}` : ""}
                        {row.note ? ` · ${row.note}` : ""}
                      </li>
                    ))}
                  </ul>
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {!archived ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-48 flex-1">
            <FieldLabel>{t("linkTask")}</FieldLabel>
            <Select value={linkTask} onValueChange={setLinkTask} placeholder={t("pickTask")}>
              {(tasks.data ?? []).map((task) => (
                <SelectItem key={task.id} value={task.id}>
                  <bdi>{task.title}</bdi>
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Button size="sm" variant="secondary" disabled={!linkTask || actions.linkTask.isPending} onClick={() => actions.linkTask.mutate({ goalId: goal.id, taskId: linkTask }, { onSuccess: () => { setLinkTask(""); toast({ title: t("linked") }); }, onError: fail })}>
            {t("link")}
          </Button>
        </div>
      ) : null}
      {adding ? <AddKeyResultDialog goalId={goal.id} onClose={() => setAdding(false)} /> : null}
    </section>
  );
}

function AddKeyResultDialog({ goalId, onClose }: { goalId: string; onClose: () => void }) {
  const t = useTranslations("TeamGoals.manage");
  const { team } = useTeam();
  const actions = useTeamGoalActions(team.id);
  const [title, setTitle] = useState("");
  const [source, setSource] = useState<"MANUAL" | "TASKS">("MANUAL");
  const [start, setStart] = useState("0");
  const [target, setTarget] = useState("100");
  const [unit, setUnit] = useState("");
  const [failed, setFailed] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFailed(false);
    actions.addKeyResult.mutate(
      { goalId, input: { title, source, start: Number(start), target: Number(target), unit } },
      { onSuccess: () => { toast({ title: t("krAdded") }); onClose(); }, onError: () => setFailed(true) },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t("addKr")} size="sm" data-scope="team">
        <form method="post" onSubmit={submit} className="flex flex-col gap-3">
          <Field>
            <FieldLabel>{t("krTitle")}</FieldLabel>
            <Input value={title} maxLength={300} autoFocus onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("krSource")}</FieldLabel>
            <Select value={source} onValueChange={(value) => setSource(value as "MANUAL" | "TASKS")}>
              <SelectItem value="MANUAL">{t("sourceManual")}</SelectItem>
              <SelectItem value="TASKS">{t("sourceTasks")}</SelectItem>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel>{t("krStart")}</FieldLabel>
              <Input type="number" inputMode="decimal" dir="ltr" value={start} onChange={(event) => setStart(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel>{t("krTarget")}</FieldLabel>
              <Input type="number" inputMode="decimal" dir="ltr" value={target} onChange={(event) => setTarget(event.target.value)} />
            </Field>
          </div>
          <Field>
            <FieldLabel>{t("krUnit")}</FieldLabel>
            <Input value={unit} maxLength={30} onChange={(event) => setUnit(event.target.value)} />
          </Field>
          {failed ? <InlineAlert tone="danger" title={t("krFailed")} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={!title.trim() || actions.addKeyResult.isPending}>
              {t("addKr")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

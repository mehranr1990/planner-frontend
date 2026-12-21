"use client";

import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent, type ReactNode } from "react";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { ProjectPerson } from "@/data/project-domain";
import type { TaskFieldValue } from "@/data/project-work-domain";
import { useProjectGoals } from "@/data/personal-services-queries";
import {
  useLinkGoal,
  useTaskActivity,
  useTaskChecklist,
  useTaskFields,
  useTaskHistory,
  useTaskWorkLogs,
  useTaskWorkflow,
  useTaskWorkflowActions,
} from "@/data/project-work-queries";
import { RepositoryError } from "@/data/repositories";
import { localInstant } from "@/data/api/api-tasks-repository";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { DayField } from "../milestones/structure-dialogs";
import { useProjectFormat } from "../format";

/*
 * P04 · the task drawer's server-backed depth: workflow binding and approvals (PRJ-2), custom-field values,
 * checklist, work log, history and activity (PRJ-3). Every value is the server's; each write is a real save that
 * reports the reason on failure and never claims success first. Controls appear only for what the caller's
 * capabilities allow (the server still decides). Demo mode has none of this data and says so.
 */

/** A failed server call as a sentence (never the raw server text). */
export function useWorkError() {
  const t = useTranslations("ProjectWork.error");
  return (error: unknown): string => {
    if (error instanceof RepositoryError) {
      if (error.code === "unsupported") return t("demo");
      if (error.code === "conflict") return t("conflict");
      if (error.code === "forbidden") return t("forbidden");
      if (error.code === "invalid") return t("invalid");
      if (error.code === "not-found") return t("gone");
    }
    return t("failed");
  };
}

function Panel({ query, children }: { query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }; children: ReactNode }) {
  const t = useTranslations("ProjectWork");
  const message = useWorkError();
  if (query.isPending) return <p className="text-sm text-fg-muted">{t("loading")}</p>;
  if (query.isError)
    return <InlineAlert tone="warning" title={message(query.error)} action={<InlineAlertAction onClick={() => void query.refetch()}>{t("retry")}</InlineAlertAction>} />;
  return <>{children}</>;
}

const who = (person: ProjectPerson | null, fallback: string) => person?.name || fallback;

// ── workflow binding and approvals ──────────────────────────────────────

export function WorkflowCard({ projectId, taskId, canMove }: { projectId: string; taskId: string; canMove: boolean }) {
  const t = useTranslations("ProjectWork.workflow");
  const format = useProjectFormat();
  const message = useWorkError();
  const query = useTaskWorkflow(projectId, taskId);
  const actions = useTaskWorkflowActions(projectId, taskId);
  const [error, setError] = useState<string | null>(null);
  if (query.isError || query.isPending) return null;
  const state = query.data;
  const pending = state.approvals.filter((approval) => approval.state === "REQUESTED");
  const run = async (work: () => Promise<unknown>, done: string) => {
    setError(null);
    try {
      await work();
      toast({ title: done });
    } catch (caught) {
      setError(caught instanceof RepositoryError && caught.code === "forbidden" ? t("approverOnly") : message(caught));
    }
  };
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 rounded-row bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-fg">
          {state.binding ? t("on", { version: format.number(state.binding.version), state: state.binding.stateLabel }) : t("none")}
        </p>
        {state.moveTo && canMove ? (
          <Button type="button" size="sm" variant="secondary" disabled={actions.bind.isPending} onClick={() => void run(() => actions.bind.mutateAsync(), t("moved", { version: format.number(state.moveTo!.version) }))}>
            {state.binding ? t("move", { version: format.number(state.moveTo.version) }) : t("bind", { version: format.number(state.moveTo.version) })}
          </Button>
        ) : null}
      </div>
      {state.binding && state.moveTo ? <p className="text-xs font-medium text-fg-secondary">{t("notMigrated", { version: format.number(state.moveTo.version) })}</p> : null}
      {pending.map((approval) => (
        <div key={approval.id} className="flex flex-col gap-2 rounded-row bg-subtle p-3">
          <p className="text-sm font-semibold text-fg">{t("pending")}</p>
          <p className="text-xs text-fg-secondary">
            <bdi>{approval.edge}</bdi> · {t("requestedBy", { name: who(approval.requestedBy, t("someone")), when: format.relative(approval.createdAt) })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={actions.decide.isPending} onClick={() => void run(() => actions.decide.mutateAsync({ approvalId: approval.id, decision: "approve" }), t("approved"))}>
              {t("approve")}
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={actions.decide.isPending} onClick={() => void run(() => actions.decide.mutateAsync({ approvalId: approval.id, decision: "reject" }), t("rejected"))}>
              {t("reject")}
            </Button>
          </div>
        </div>
      ))}
      {state.approvals.filter((approval) => approval.state !== "REQUESTED").slice(-3).map((approval) => (
        <p key={approval.id} className="text-xs text-fg-secondary">
          {t(`decided.${approval.state}`)} · <bdi>{approval.edge}</bdi>
        </p>
      ))}
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </section>
  );
}

// ── custom-field values ─────────────────────────────────────────────────

const NONE = "__none";

export function TaskFieldsPanel({ projectId, taskId, canEdit }: { projectId: string; taskId: string; canEdit: boolean }) {
  const t = useTranslations("ProjectWork.fields");
  const message = useWorkError();
  const { query, save } = useTaskFields(projectId, taskId);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const commit = (fieldId: string, value: TaskFieldValue["value"]) => {
    setError(null);
    save.mutate({ fieldId, value }, { onError: (caught) => setError(message(caught)) });
  };
  return (
    <Panel query={query}>
      {query.data && query.data.fields.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <div className="flex flex-col gap-3">
        {query.data?.fields.map((field) => {
          const label = <span className="text-xs font-semibold text-fg-secondary">{field.name}</span>;
          const readOnly = !canEdit;
          if (field.kind === "BOOLEAN")
            return <Checkbox key={field.fieldId} checked={field.value === true} disabled={readOnly || save.isPending} label={<bdi>{field.name}</bdi>} wrapperClassName="min-h-10" onCheckedChange={(checked) => commit(field.fieldId, checked === true)} />;
          if (field.kind === "DATE")
            return readOnly ? (
              <div key={field.fieldId} className="flex flex-col gap-1">{label}<span className="text-sm text-fg">{field.display ?? t("none")}</span></div>
            ) : (
              <DayField key={field.fieldId} label={field.name} value={typeof field.value === "string" ? field.value : null} onChange={(day) => commit(field.fieldId, day)} />
            );
          if (field.kind === "SINGLE_SELECT" || field.kind === "PERSON") {
            const items = field.kind === "PERSON" ? (query.data?.members ?? []).map((member) => ({ id: member.id, label: member.name })) : field.options;
            return (
              <div key={field.fieldId} className="flex flex-col gap-1">
                {label}
                <Select value={typeof field.value === "string" ? field.value : NONE} disabled={readOnly || save.isPending} onValueChange={(value) => commit(field.fieldId, value === NONE ? null : value)}>
                  <SelectItem value={NONE}>{t("none")}</SelectItem>
                  {items.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      <bdi>{item.label}</bdi>
                    </SelectItem>
                  ))}
                </Select>
              </div>
            );
          }
          if (field.kind === "MULTI_SELECT") {
            const chosen = new Set(Array.isArray(field.value) ? field.value : []);
            return (
              <fieldset key={field.fieldId} className="flex flex-col gap-1">
                <legend className="text-xs font-semibold text-fg-secondary">{field.name}</legend>
                {field.options.map((option) => (
                  <Checkbox
                    key={option.id}
                    checked={chosen.has(option.id)}
                    disabled={readOnly || save.isPending}
                    label={<bdi>{option.label}</bdi>}
                    wrapperClassName="min-h-10"
                    onCheckedChange={(checked) => commit(field.fieldId, [...(checked === true ? [...chosen, option.id] : [...chosen].filter((id) => id !== option.id))])}
                  />
                ))}
              </fieldset>
            );
          }
          // TEXT / NUMBER: saved when the field loses focus with a changed value.
          const shown = drafts[field.fieldId] ?? (typeof field.value === "string" ? field.value : "");
          return (
            <div key={field.fieldId} className="flex flex-col gap-1">
              {label}
              <Input
                dir="auto"
                inputMode={field.kind === "NUMBER" ? "decimal" : undefined}
                value={shown}
                disabled={readOnly || save.isPending}
                aria-label={field.name}
                onChange={(event) => setDrafts((current) => ({ ...current, [field.fieldId]: event.target.value }))}
                onBlur={() => {
                  if (drafts[field.fieldId] === undefined || drafts[field.fieldId] === (typeof field.value === "string" ? field.value : "")) return;
                  commit(field.fieldId, drafts[field.fieldId]!.trim() === "" ? null : drafts[field.fieldId]!.trim());
                  setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== field.fieldId)));
                }}
              />
            </div>
          );
        })}
      </div>
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </Panel>
  );
}

// ── checklist ───────────────────────────────────────────────────────────

export function TaskChecklistPanel({ projectId, taskId, canEdit }: { projectId: string; taskId: string; canEdit: boolean }) {
  const t = useTranslations("ProjectWork.checklist");
  const format = useProjectFormat();
  const message = useWorkError();
  const checklist = useTaskChecklist(projectId, taskId);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fail = (caught: unknown) => setError(message(caught));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (!name || checklist.add.isPending) return;
    setError(null);
    checklist.add.mutate(name, { onSuccess: () => setTitle(""), onError: fail });
  };
  return (
    <Panel query={checklist.query}>
      {checklist.query.data ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-bold text-fg-secondary">{t("progress", { done: format.number(checklist.query.data.done), total: format.number(checklist.query.data.total) })}</p>
          {checklist.query.data.items.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
          <ul className="flex flex-col gap-1">
            {checklist.query.data.items.map((item) => (
              <li key={item.id} className="flex items-center gap-1">
                <Checkbox
                  checked={item.completed}
                  disabled={!canEdit}
                  label={<bdi className={item.completed ? "text-fg-muted line-through" : undefined}>{item.title}</bdi>}
                  wrapperClassName="min-h-10 min-w-0 flex-1"
                  onCheckedChange={(checked) => checklist.update.mutate({ itemId: item.id, patch: { completed: checked === true } }, { onError: fail })}
                />
                {canEdit ? (
                  <Button type="button" size="icon" variant="ghost" aria-label={t("remove", { title: item.title })} onClick={() => checklist.remove.mutate(item.id, { onError: fail })}>
                    <Icon icon={Trash2} size={16} />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {canEdit ? (
            <form method="post" className="flex items-center gap-2" onSubmit={submit}>
              <Input dir="auto" value={title} maxLength={300} placeholder={t("placeholder")} aria-label={t("placeholder")} onChange={(event) => setTitle(event.target.value)} />
              <Button type="submit" disabled={!title.trim() || checklist.add.isPending}>
                {t("add")}
              </Button>
            </form>
          ) : null}
          {error ? <InlineAlert tone="danger" title={error} /> : null}
        </div>
      ) : null}
    </Panel>
  );
}

// ── project goal link ───────────────────────────────────────────────────

/** Links this task to one of the Project's goals; the server owns the goal's progress. */
export function GoalLinkPanel({ projectId, taskId, canLink }: { projectId: string; taskId: string; canLink: boolean }) {
  const t = useTranslations("ProjectWork.goal");
  const message = useWorkError();
  const goals = useProjectGoals(projectId);
  const link = useLinkGoal(projectId);
  const [goalId, setGoalId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const open = (goals.data ?? []).filter((goal) => goal.status !== "COMPLETED" && goal.status !== "ABANDONED");
  if (!canLink || goals.isError || open.length === 0) return null;
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2">
      <h3 className="text-xs font-bold text-fg-secondary">{t("title")}</h3>
      <div className="flex items-center gap-2">
        <Select value={goalId || undefined} onValueChange={setGoalId} aria-label={t("pick")} placeholder={t("pick")}>
          {open.map((goal) => (
            <SelectItem key={goal.id} value={goal.id}>
              <bdi>{goal.title}</bdi>
            </SelectItem>
          ))}
        </Select>
        <Button
          type="button"
          disabled={!goalId || link.isPending}
          onClick={() => {
            setError(null);
            link.mutate({ goalId, taskId }, { onSuccess: () => toast({ title: t("linked") }), onError: (caught) => setError(message(caught)) });
          }}
        >
          {t("link")}
        </Button>
      </div>
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </section>
  );
}

// ── work log ────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");
const duration = (secondsTotal: number, t: (key: "hm", values: { h: string; m: string }) => string, number: (value: number) => string) =>
  t("hm", { h: number(Math.floor(secondsTotal / 3600)), m: number(Math.floor((secondsTotal % 3600) / 60)) });

export function TaskTimePanel({ projectId, taskId, canLog }: { projectId: string; taskId: string; canLog: boolean }) {
  const t = useTranslations("ProjectWork.time");
  const format = useProjectFormat();
  const when = useRecoveryFormat();
  const message = useWorkError();
  const logs = useTaskWorkLogs(projectId, taskId);
  const today = new Date();
  const [day, setDay] = useState(`${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("10:00");
  const [error, setError] = useState<string | null>(null);
  const wrong = !day || !from || !to || to <= from;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (wrong || logs.add.isPending) return;
    setError(null);
    logs.add.mutate({ startedAt: localInstant(day, from), endedAt: localInstant(day, to) }, { onSuccess: () => toast({ title: t("added") }), onError: (caught) => setError(message(caught)) });
  };
  const live = (logs.query.data ?? []).filter((entry) => !entry.voided);
  const total = live.reduce((sum, entry) => sum + entry.seconds, 0);
  return (
    <Panel query={logs.query}>
      <div className="flex flex-col gap-3">
        <p className="text-xs font-bold text-fg-secondary">{t("total", { time: duration(total, (_key, values) => t("hm", values), format.number) })}</p>
        {(logs.query.data ?? []).length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
        <ul className="flex flex-col gap-1">
          {(logs.query.data ?? []).map((entry) => (
            <li key={entry.id} className="flex items-center gap-2 rounded-row px-2 py-1.5 hover:bg-subtle">
              <span className={entry.voided ? "min-w-0 flex-1 text-sm text-fg-muted line-through" : "min-w-0 flex-1 text-sm text-fg"}>
                <bdi>{when.dateTime(entry.startedAt)}</bdi> · {duration(entry.seconds, (_key, values) => t("hm", values), format.number)}
                <span className="block text-xs text-fg-secondary">
                  <bdi>{who(entry.actor, t("someone"))}</bdi>
                  {entry.voided ? ` · ${t("voided")}` : ""}
                </span>
              </span>
              {!entry.voided && canLog && entry.mine ? (
                <Button type="button" size="sm" variant="ghost" disabled={logs.void.isPending} onClick={() => logs.void.mutate(entry.id, { onError: (caught) => setError(message(caught)) })}>
                  {t("void")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {canLog ? (
          <form method="post" className="flex flex-col gap-2" onSubmit={submit} noValidate>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-xs font-semibold text-fg-secondary">
                {t("day")}
                <Input type="date" dir="ltr" value={day} onChange={(event) => setDay(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-fg-secondary">
                {t("from")}
                <Input type="time" dir="ltr" value={from} onChange={(event) => setFrom(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-fg-secondary">
                {t("to")}
                <Input type="time" dir="ltr" value={to} onChange={(event) => setTo(event.target.value)} />
              </label>
            </div>
            {to <= from ? <p className="text-xs font-medium text-danger-text">{t("wrong")}</p> : null}
            <Button type="submit" className="self-start" disabled={wrong || logs.add.isPending}>
              {t("add")}
            </Button>
          </form>
        ) : null}
        {error ? <InlineAlert tone="danger" title={error} /> : null}
      </div>
    </Panel>
  );
}

// ── history and activity ────────────────────────────────────────────────

const humanize = (action: string) => action.replace(/[._]+/g, " ").toLowerCase();
const brief = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value).slice(0, 80);
  return null;
};

export function TaskHistoryPanel({ projectId, taskId }: { projectId: string; taskId: string }) {
  const t = useTranslations("ProjectWork.history");
  const when = useRecoveryFormat();
  const history = useTaskHistory(projectId, taskId);
  const activity = useTaskActivity(projectId, taskId);
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t("changes")} className="flex flex-col gap-1">
        <h3 className="text-xs font-bold text-fg-secondary">{t("changes")}</h3>
        <Panel query={history}>
          {history.data?.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
          <ul className="flex flex-col gap-1">
            {history.data?.map((entry) => (
              <li key={entry.id} className="rounded-row px-2 py-1.5 text-sm text-fg hover:bg-subtle">
                <bdi>{humanize(entry.action)}</bdi>
                {brief(entry.before) !== null || brief(entry.after) !== null ? (
                  <span className="text-fg-secondary">
                    {" "}
                    · <bdi>{brief(entry.before) ?? "—"}</bdi> → <bdi>{brief(entry.after) ?? "—"}</bdi>
                  </span>
                ) : null}
                <span className="block text-xs text-fg-secondary">
                  <bdi>{who(entry.actor, t("someone"))}</bdi> · {when.dateTime(entry.at)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      </section>
      <section aria-label={t("activity")} className="flex flex-col gap-1">
        <h3 className="text-xs font-bold text-fg-secondary">{t("activity")}</h3>
        <Panel query={activity}>
          {activity.data?.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
          <ul className="flex flex-col gap-1">
            {activity.data?.map((entry) => (
              <li key={entry.id} className="rounded-row px-2 py-1.5 text-sm text-fg hover:bg-subtle">
                <bdi>{humanize(entry.action)}</bdi>
                <span className="block text-xs text-fg-secondary">
                  <bdi>{who(entry.actor, t("someone"))}</bdi> · {when.dateTime(entry.at)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      </section>
    </div>
  );
}


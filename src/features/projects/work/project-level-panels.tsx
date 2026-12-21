"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent, type ReactNode } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerNow } from "@/data/clock";
import { useProjectMembers, useProjectMilestones, useProjectPhases } from "@/data/project-queries";
import { useMemberAssignments, useProjectHealth, useReportSnapshots, useScopeHistory } from "@/data/project-work-queries";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { useProjectFormat } from "../format";
import { useProject } from "../project-gate";
import { useWorkError } from "./task-work-panels";

/*
 * PRJ-5 · project-level server data: responsibility assignments (who looks after a phase or milestone), the
 * advisory health reading, report snapshots and the scope history. Everything shown is what the server returns;
 * "Unknown" is never turned into a number, and a view the caller may not read is simply not shown.
 */

function Section({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-[28px] bg-surface p-4">
      <h2 id={id} className="text-sm font-bold text-fg">
        {title}
      </h2>
      {children}
    </section>
  );
}

// ── responsibilities (member assignments) ───────────────────────────────

export function ResponsibilitiesPanel() {
  const t = useTranslations("ProjectWork.assignments");
  const message = useWorkError();
  const { project, capabilities } = useProject();
  const { query, assign, revoke } = useMemberAssignments(project.id);
  const members = useProjectMembers(project.id);
  const phases = useProjectPhases(project.id);
  const milestones = useProjectMilestones(project.id);
  const [accessId, setAccessId] = useState("");
  const [kind, setKind] = useState<"PHASE" | "MILESTONE">("PHASE");
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const canManage = capabilities.manageMembers || capabilities.manageJuniorMembers;
  const targets = kind === "PHASE" ? (phases.data ?? []).map((phase) => ({ id: phase.id, name: phase.name })) : (milestones.data ?? []).map((milestone) => ({ id: milestone.id, name: milestone.title }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!accessId || !targetId || assign.isPending) return;
    setError(null);
    assign.mutate({ accessId, target: { kind, id: targetId } }, { onSuccess: () => (toast({ title: t("assigned" ) }), setTargetId("")), onError: (caught) => setError(message(caught)) });
  };
  if (query.isError) return null;
  const live = (query.data ?? []).filter((item) => !item.revokedAt);
  return (
    <Section id="responsibilities" title={t("title")}>
      <p className="text-xs font-medium text-fg-secondary">{t("intro")}</p>
      {query.isPending ? <p className="text-sm text-fg-muted">{t("loading")}</p> : null}
      {query.data && live.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-1">
        {live.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-2 rounded-row px-2 py-1.5 hover:bg-subtle">
            <span className="min-w-0 text-sm text-fg">
              <bdi className="font-semibold">{item.person?.name ?? t("someone")}</bdi> · {t(`kind.${item.target.kind}`)} <bdi>{item.target.name}</bdi>
            </span>
            {canManage ? (
              <Button type="button" size="sm" variant="ghost" className="text-danger-text" disabled={revoke.isPending} onClick={() => revoke.mutate(item.id, { onSuccess: () => toast({ title: t("revoked") }), onError: (caught) => setError(message(caught)) })}>
                {t("revoke")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <form method="post" className="grid gap-2 sm:grid-cols-2" onSubmit={submit} noValidate>
          <Select value={accessId || undefined} onValueChange={setAccessId} aria-label={t("member")} placeholder={t("member")}>
            {(members.data ?? []).map((person) => (
              <SelectItem key={person.id} value={person.id}>
                <bdi>{person.name}</bdi>
              </SelectItem>
            ))}
          </Select>
          <Select value={kind} onValueChange={(value) => (setKind(value as "PHASE" | "MILESTONE"), setTargetId(""))} aria-label={t("what")}>
            <SelectItem value="PHASE">{t("kind.PHASE")}</SelectItem>
            <SelectItem value="MILESTONE">{t("kind.MILESTONE")}</SelectItem>
          </Select>
          <Select value={targetId || undefined} onValueChange={setTargetId} aria-label={t("target")} placeholder={t("target")}>
            {targets.map((target) => (
              <SelectItem key={target.id} value={target.id}>
                <bdi>{target.name}</bdi>
              </SelectItem>
            ))}
          </Select>
          <Button type="submit" className="justify-self-start" disabled={!accessId || !targetId || assign.isPending}>
            {t("assign")}
          </Button>
        </form>
      ) : null}
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </Section>
  );
}

// ── health (advisory) ───────────────────────────────────────────────────

export function ProjectHealthCard() {
  const t = useTranslations("ProjectWork.health");
  const format = useProjectFormat();
  const when = useRecoveryFormat();
  const { project } = useProject();
  const health = useProjectHealth(project.id);
  if (health.isPending || health.isError || !health.data) return null;
  const data = health.data;
  return (
    <Section id="project-health" title={t("title")}>
      <p className="text-lg font-bold text-fg">{t(`state.${data.state}`)}</p>
      {data.advisory ? <p className="text-xs font-medium text-fg-secondary">{t("advisory")}</p> : null}
      {data.reasons.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-fg">
          {data.reasons.map((reason) => (
            <li key={reason}>{t(`reason.${reason}` as "reason.OVERDUE_WORK")}</li>
          ))}
        </ul>
      ) : null}
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(
          [
            ["eligible", data.eligibleTasks],
            ["completed", data.completedTasks],
            ["overdue", data.overdueTasks],
            ["blocked", data.blockedTasks],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="rounded-row bg-subtle px-3 py-2">
            <dt className="text-xs font-semibold text-fg-secondary">{t(`observed.${key}`)}</dt>
            <dd className="text-sm font-bold text-fg tabular">{format.number(value)}</dd>
          </div>
        ))}
        <div className="rounded-row bg-subtle px-3 py-2">
          <dt className="text-xs font-semibold text-fg-secondary">{t("observed.progress")}</dt>
          <dd className="text-sm font-bold text-fg tabular">{data.progressPercent === null ? t("unknown") : format.percent(Math.floor(data.progressPercent))}</dd>
        </div>
      </dl>
      <p className="text-xs text-fg-muted">{t("asOf", { when: when.dateTime(data.asOf) })}</p>
    </Section>
  );
}

// ── report snapshots ────────────────────────────────────────────────────

const DAY = 86_400_000;

export function SnapshotsPanel() {
  const t = useTranslations("ProjectWork.snapshots");
  const format = useProjectFormat();
  const when = useRecoveryFormat();
  const message = useWorkError();
  const { project, capabilities } = useProject();
  const { query, create } = useReportSnapshots(project.id);
  const [days, setDays] = useState("30");
  const [error, setError] = useState<string | null>(null);
  if (query.isError) return null;
  const take = () => {
    const toAt = getPlannerNow();
    setError(null);
    create.mutate({ fromAt: new Date(Date.parse(toAt) - Number(days) * DAY).toISOString(), toAt }, { onSuccess: () => toast({ title: t("taken") }), onError: (caught) => setError(message(caught)) });
  };
  return (
    <Section id="report-snapshots" title={t("title")}>
      <p className="text-xs font-medium text-fg-secondary">{t("intro")}</p>
      {capabilities.exportAnalytics ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={days} onValueChange={setDays} aria-label={t("window")}>
            {["7", "30", "90"].map((value) => (
              <SelectItem key={value} value={value}>
                {t("lastDays", { n: format.number(Number(value)) })}
              </SelectItem>
            ))}
          </Select>
          <Button type="button" disabled={create.isPending} onClick={take}>
            {t("take")}
          </Button>
        </div>
      ) : null}
      {error ? <InlineAlert tone="danger" title={error} /> : null}
      {query.data?.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {query.data?.map((snapshot) => (
          <li key={snapshot.id} className="flex flex-col gap-1 rounded-row bg-subtle p-3">
            <span className="text-xs font-semibold text-fg-secondary">
              {t("takenAt", { when: when.dateTime(snapshot.createdAt) })} · {format.range(snapshot.report.fromAt.slice(0, 10), snapshot.report.toAt.slice(0, 10))}
            </span>
            <span className="text-sm text-fg">
              {t("line", {
                tasks: format.number(snapshot.report.taskCount),
                done: format.number(snapshot.report.statusCounts.DONE),
                overdue: format.number(snapshot.report.overdueTaskCount),
                risks: format.number(snapshot.report.openRiskCount),
              })}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ── scope history ───────────────────────────────────────────────────────

export function ScopeHistoryPanel() {
  const t = useTranslations("ProjectWork.scope");
  const when = useRecoveryFormat();
  const { project } = useProject();
  const history = useScopeHistory(project.id);
  if (history.isError) return null;
  return (
    <Section id="scope-history" title={t("title")}>
      {history.isPending ? <p className="text-sm text-fg-muted">{t("loading")}</p> : null}
      {history.data?.length === 0 ? <p className="text-sm text-fg-muted">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-1">
        {history.data?.map((entry) => (
          <li key={entry.id} className="rounded-row px-2 py-1.5 text-sm text-fg hover:bg-subtle">
            <bdi>{entry.action.replace(/[._]+/g, " ").toLowerCase()}</bdi> · {t(`entity.${entry.entityType}` as "entity.TASK")}
            <span className="block text-xs text-fg-secondary">
              <bdi>{entry.actor?.name ?? t("someone")}</bdi> · {when.dateTime(entry.at)}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

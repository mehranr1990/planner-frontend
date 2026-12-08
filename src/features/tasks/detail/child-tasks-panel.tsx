"use client";
import { useEffectiveConfiguration } from "@/features/personal/use-effective-configuration";
import Link from "next/link";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { useRepositories } from "@/data/provider";
import type { Task } from "@/data/domain";
import { taskDetailHref } from "@/features/personal/routes";
import { useCommandKey, RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState } from "@/components/feedback/state-views";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { WorkContextPicker } from "../work-context-picker";
import { usePreferences } from "@/features/preferences/use-preferences";
import { formatNumber } from "@/lib/locale/digits";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";

export async function readChildTasks(api: PersonalGapServices, id: string, signal?: AbortSignal) {
  const first = await api.subtasks.list({ path: { id }, query: { limit: "100" }, signal });
  const items = [...first.items];
  let cursor = first.nextCursor;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor)) throw new Error("Repeated cursor");
    seen.add(cursor);
    const page = await api.subtasks.list({ path: { id }, query: { limit: "100", cursor }, signal });
    items.push(...page.items); cursor = page.nextCursor;
  }
  return items;
}

export function ChildTasksPanel({ task, onContext }: { task: Task; onContext(context: Task["context"]): void }) {
  const t = useTranslations("Personal.runtime");
  const { personalGap: api } = useRepositories();
  const { digits } = usePreferences();
  const format=useTasksFormat();
  const client = useQueryClient();
  const key = useCommandKey();const config=useEffectiveConfiguration();
  const [title, setTitle] = useState("");
  const children = useQuery({ queryKey: ["task-children", task.id], enabled: !!api, queryFn: ({ signal }) => readChildTasks(api!, task.id, signal), retry: false });
  const create = useMutation({ mutationFn: () => { if(!config.tasksEnabled)throw new Error("FEATURE_DISABLED");const body = { title: title.trim(), ...(task.energy ? { energy: ({ low: "LOW", medium: "MEDIUM", high: "HIGH" } as const)[task.energy] } : {}), context: task.context ?? null }; return api!.subtasks.create({ path: { id: task.id }, header: { "Idempotency-Key": key({ parent: task.id, body }) }, body }); }, onSuccess: async () => { key.reset(); setTitle(""); await Promise.all([client.invalidateQueries({ queryKey: ["task-children", task.id] }), client.invalidateQueries({ queryKey: ["tasks"] })]); }, retry: false });
  return <ProductCard className="gap-3">
    {task.parentTaskId ? <Link className="text-sm font-bold text-scope-deep underline" href={taskDetailHref(task.parentTaskId)}>{t("parentTask")}</Link> : null}
    <WorkContextPicker value={task.context ?? null} onChange={onContext} />
    {api ? <><h2 className="type-h3">{t("subtasks")}</h2>
      {children.isPending ? <LoadingState /> : children.error ? <RuntimeError error={children.error} retry={() => void children.refetch()} /> : <>
        <p className="text-sm text-fg-muted">{t("childrenProgress", { done: formatNumber(children.data?.filter(c => c.status === "DONE").length ?? 0, digits), total: formatNumber(children.data?.length ?? 0, digits) })}</p>
        {children.data?.length ? <ul className="flex flex-col gap-2">{children.data.map(child => <li key={child.id} className="rounded-xl bg-raised p-3"><Link className="font-semibold underline" href={taskDetailHref(child.id)}><bdi dir="auto">{child.title}</bdi></Link><p className="text-sm text-fg-muted">{t(`taskStates.${child.status}`)} · {format.priority(({NONE:null,LOW:"low",MEDIUM:"medium",HIGH:"high",URGENT:"urgent"}as const)[child.priority])}{child.energy?` · ${format.energy(({LOW:"low",MEDIUM:"medium",HIGH:"high"}as const)[child.energy])}`:""}{child.context ? ` · ${t(child.context)}` : null}{child.scheduledDate?` · ${t("scheduledDate")}: ${format.dateHeader(child.scheduledDate)}`:""}{child.dueAt?` · ${t("dueDate")}: ${format.dateHeader(dayOfInstant(child.dueAt))}`:""}</p></li>)}</ul> : <EmptyState title={t("subtasks")} description={null} />}
      </>}
      <form method="post" onSubmit={e => { e.preventDefault(); if (!create.isPending && title.trim()) create.mutate(); }} className="flex flex-wrap gap-2"><Input aria-label={t("title")} value={title} onChange={e => setTitle(e.target.value)} maxLength={300} required className="min-w-0 flex-1" /><Button type="submit" disabled={!config.tasksEnabled||create.isPending || !title.trim()}>{t("newChild")}</Button></form>
      {create.error ? <RuntimeError error={create.error} /> : null}
    </> : null}
  </ProductCard>;
}

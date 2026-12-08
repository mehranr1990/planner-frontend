"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { useMyDay } from "@/features/my-day/my-day-context";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { useUnifiedCalendar } from "./aggregate-queries";
import { canonicalDestination } from "./aggregate-model";
import { WorkloadCard } from "./unified-work";

/** Read-only commitments supplement the existing Personal planning timeline. They grant no scheduling authority. */
export function MyDayCommitments(){
  const {day}=useMyDay();const {personalGap:api}=useRepositories();const t=useTranslations("Personal.integration");const f=useTasksFormat();const to=addDaysToDay(day,1);
  const q=useUnifiedCalendar({from:day,to,timezone:getPlannerTimeZone(),limit:100});
  if(!api)return null;const rows=q.error?[]:[...new Map(q.data?.pages.flatMap(p=>p.items).filter(i=>i.source.kind!=="PERSONAL").map(i=>[i.identity,i])??[]).values()];
  return <><ProductCard className="gap-3"><h2 className="type-h2">{t("dayCommitments")}</h2><p className="text-xs text-fg-muted">{f.dateHeader(day)} · {t("readOnlyProjection")}</p>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:rows.length?<ul className="flex flex-col gap-2">{rows.map(row=>{const href=canonicalDestination(row.navigation);return <li key={row.identity} className="flex min-w-0 flex-col gap-1 rounded-row bg-raised p-3"><p className="text-xs text-fg-muted">{t(`contexts.${row.source.kind}`)} · {t(`calendarKinds.${row.kind}`)} · <bdi>{row.source.displayName}</bdi></p><p className="break-words font-semibold" dir="auto">{row.title??t("untitled")}</p>{href?<Button asChild variant="ghost"><Link href={href}>{t("openSource")}</Link></Button>:<span className="text-xs text-fg-muted">{t("destinationUnavailable")}</span>}</li>;})}</ul>:<p>{t("empty")}</p>}{!q.error&&q.hasNextPage?<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}</ProductCard><WorkloadCard from={day} to={to}/></>;
}

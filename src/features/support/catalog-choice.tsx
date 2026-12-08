"use client";
import { useEffect } from "react";
import type { ResponseData } from "@/api/client";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { useAccount } from "@/features/auth/account-provider";
import { usePreferences } from "@/features/preferences/use-preferences";
import { LoadingState } from "@/components/feedback/state-views";
import { Select, SelectItem } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";

type CatalogItem=ResponseData<"/api/v1/support/categories","get">["items"][number]|ResponseData<"/api/v1/moderation/reasons","get">["items"][number];
type CatalogPage={items:CatalogItem[];nextCursor:string|null};
export type CatalogSelection = { id: string; legacy: string; valid: boolean };
/** An empty eligible catalog permits explicit legacy text; errors never invent a fallback catalog. */
export function CatalogChoice({ queueId, kind, value, onChange }: { queueId?: string; kind?: "TASK"|"NOTE"|"MESSAGE"; value: CatalogSelection; onChange(value: CatalogSelection): void }) {
  const { personalGap: api }=useRepositories();const account=useAccount();const {locale}=usePreferences();const t=useTranslations("Personal.integration");
  const q=useInfiniteQuery({queryKey:["engagement-catalog",account?.session.user.id,queueId,kind],enabled:!!api&&!!(queueId||kind),initialPageParam:undefined as string|undefined,queryFn:async({signal,pageParam}):Promise<CatalogPage>=>kind?api!.moderation.getReasons({query:{kind,after:pageParam,limit:100},signal}):api!.support.getCategories({query:{queueId:queueId!,after:pageParam,limit:100},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false,gcTime:0});
  const rows=q.data?.pages.flatMap(p=>p.items).filter(r=>r.enabled!==false&&!r.archivedAt&&(!kind||!("targetKinds"in r)||r.targetKinds.includes(kind))).sort((a,b)=>(a.position??0)-(b.position??0)||a.id.localeCompare(b.id))??[];
  const title=kind?t("reportReason"):t("category");
  const valid=q.isSuccess&&!q.isError&&(rows.length>0?rows.some(r=>r.id===value.id):!q.hasNextPage&&!!value.legacy.trim());
  useEffect(()=>{if(valid!==value.valid)onChange({...value,valid});},[valid,value,onChange]);
  if(!(queueId||kind))return <p className="text-xs text-fg-muted">{t("chooseQueue")}</p>;
  if(q.isPending)return <LoadingState/>;
  if(q.error)return <RuntimeError error={q.error} retry={()=>void q.refetch()}/>;
  const selected=rows.find(r=>r.id===value.id);const translation=selected?.translations?.find(tr=>tr.locale===locale);
  return <div className="flex min-w-0 flex-col gap-2">{rows.length?<Select aria-label={title} value={value.id} onValueChange={id=>onChange({id,legacy:"",valid:rows.some(r=>r.id===id)})}>{rows.map(row=><SelectItem key={row.id} value={row.id}>{row.translations?.find(tr=>tr.locale===locale)?.name??row.name}</SelectItem>)}</Select>:q.hasNextPage?null:<><p className="text-xs text-fg-muted">{t("legacyCatalog")}</p><Input aria-label={title} required maxLength={80} value={value.legacy} onChange={e=>onChange({id:"",legacy:e.target.value,valid:!!e.target.value.trim()})}/></>}{translation?.description??selected?.description?<p className="text-xs text-fg-muted">{translation?.description??selected?.description}</p>:null}{q.hasNextPage?<Button variant="secondary" disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}</div>;
}

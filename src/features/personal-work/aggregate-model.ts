import type { RequestInitFor, ResponseData } from "@/api/client";
import type { DayBlock } from "@/features/my-day/domain/day-blocks";
import { addDaysToDay, dayOfInstant, instantAt, minutesFromDayStart } from "@/lib/dates/clock-time";

export type WorkQuery = NonNullable<RequestInitFor<"/api/v1/me/work/aggregate", "get">["query"]>;
export type WorkItem = ResponseData<"/api/v1/me/work/aggregate", "get">["items"][number];
export type CalendarItem = ResponseData<"/api/v1/me/calendar/aggregate", "get">["items"][number];
export const RESOURCE_KINDS: WorkQuery["resourceKind"][] = ["TASK","GOAL","COMMITMENT","ASSIGNMENT","ACTIVITY","INVITATION","APPROVAL","NOTIFICATION","COMMUNICATION","MEMBERSHIP"];
export const SOURCE_KINDS: NonNullable<WorkQuery["sourceKind"]>[] = ["PERSONAL","PROJECT","TEAM","COMPANY","SOCIAL","MEETING","CONVERSATION","PLATFORM"];
export const RESOURCE_TYPES: WorkItem["resourceType"][] = ["TASK","GOAL","SOCIAL_GOAL","TASK_ASSIGNMENT","TEAM_TASK_ASSIGNMENT","TASK_WORKFLOW_APPROVAL","COMPANY_FINANCIAL_APPROVAL","SOCIAL_JOIN_REQUEST","NOTIFICATION","SHARED_ASSIGNMENT_NOTIFICATION","TEAM_NOTIFICATION","COMPANY_NOTIFICATION","SOCIAL_NOTICE","P4_NOTICE","CONTEXT_INVITATION","MEETING_INVITATION","CONVERSATION_INVITATION","CONVERSATION","ADMIN_COMMUNICATION_RECIPIENT","CONTEXT_ACCESS","SOCIAL_ACTIVITY","SOCIAL_CHECKLIST_ITEM","TASK_CHANGE","COMPANY_RESOURCE_REQUEST","COMPANY_RESOURCE_ALLOCATION","TEAM_DISCLOSURE","MESSAGE_ENTRY","MESSAGE_NOTICE"];
export const workIdentity = (item: Pick<WorkItem,"id"|"resourceType">) => `${item.resourceType}:${item.id}`;
export function uniqueWorkItems(items: WorkItem[]) { return [...new Map(items.map(item=>[workIdentity(item),item])).values()]; }

/** Only explicit canonical descriptors with an existing destination are mapped. Never guess from a title/label. */
export function canonicalDestination(navigation: {method:"GET";path:string}, id?:string): string | null {
  const path=navigation.path;
  if(!/^\/api\/v1\/[a-zA-Z0-9/_-]+$/.test(path))return null;
  if(id&&/^[a-zA-Z0-9-]+$/.test(id)){
    if(path==="/api/v1/social-group-invitations")return `/social/invitations/${id}`;
  }
  if(path==="/api/v1/support/notices")return "/personal/support";
  const routes: [RegExp,(match:RegExpMatchArray)=>string][] = [
    [/^\/api\/v1\/tasks\/([^/]+)(?:\/history)?$/,m=>`/personal/tasks/${m[1]}`],
    [/^\/api\/v1\/goals\/([^/]+)$/,m=>`/personal/goals/${m[1]}`],
    [/^\/api\/v1\/projects\/([^/]+)\/tasks\/([^/]+)(?:\/history|\/workflow\/approvals)?$/,m=>`/projects/${m[1]}/tasks/${m[2]}`],
    [/^\/api\/v1\/projects\/([^/]+)\/goals\/([^/]+)$/,m=>`/projects/${m[1]}/goals`],
    [/^\/api\/v1\/teams\/([^/]+)\/tasks\/([^/]+)(?:\/history)?$/,m=>`/teams/${m[1]}/work/${m[2]}`],
    [/^\/api\/v1\/teams\/([^/]+)\/goals\/([^/]+)$/,m=>`/teams/${m[1]}/goals`],
    [/^\/api\/v1\/companies\/([^/]+)\/contexts\/([^/]+)\/goals\/([^/]+)$/,m=>`/companies/${m[1]}/goals`],
    [/^\/api\/v1\/companies\/([^/]+)\/contexts\/([^/]+)\/finance\/approvals\/([^/]+)$/,m=>`/companies/${m[1]}/approvals/${m[3]}`],
    [/^\/api\/v1\/social-invitations\/([^/]+)$/,m=>`/social/invitations/${m[1]}`],
    [/^\/api\/v1\/social-groups\/([^/]+)\/invitations\/([^/]+)$/,m=>`/social/invitations/${m[2]}`],
    [/^\/api\/v1\/social-activities\/([^/]+)(?:\/items|\/goals(?:\/[^/]+)?)?$/,m=>`/social/activities/${m[1]}`],
    [/^\/api\/v1\/social-groups\/([^/]+)\/goals(?:\/[^/]+)?$/,m=>`/social/groups/${m[1]}/challenges`],
    [/^\/api\/v1\/social-groups\/([^/]+)\/(?:access\/me|join-requests)$/,m=>`/social/groups/${m[1]}/members`],
    [/^\/api\/v1\/conversations\/([^/]+)(?:\/(?:messages|media-messages)\/[^/]+)?$/,m=>`/messages/${m[1]}`],
    [/^\/api\/v1\/meetings\/([^/]+)$/,m=>`/messages/meetings/${m[1]}`],
    [/^\/api\/v1\/support\/tickets\/([^/]+)$/,m=>`/personal/support?ticket=${m[1]}`],
    [/^\/api\/v1\/moderation\/reports\/([^/]+)$/,m=>`/personal/support?report=${m[1]}`],
  ];
  for(const [pattern,href]of routes){const match=path.match(pattern);if(match)return href(match);}
  return null;
}

/** Segments retain the server's occurrence identity. Date-only projections stay all-day, never fabricated estimates. */
export function aggregateDayBlocks(items: CalendarItem[], day:string, untitled:string): DayBlock[] {
  const rows=[...new Map(items.map(i=>[i.identity,i])).values()];
  return rows.flatMap(row=>{
    const allDay=!row.startAt||!row.endAt;
    const markerDate=row.startDate??(row.startAt?dayOfInstant(row.startAt):null);
    const start=allDay?(markerDate?instantAt(markerDate,0):null):row.startAt;
    const end=allDay?(row.endDate?instantAt(row.endDate,0):markerDate?instantAt(addDaysToDay(markerDate,1),0):null):row.endAt;
    if(!start||!end)return [];
    const startMinutes=Math.max(0,minutesFromDayStart(start,day)),endMinutes=Math.min(1440,minutesFromDayStart(end,day));
    if(endMinutes<=startMinutes)return [];
    const scope=({PERSONAL:"personal",PROJECT:"project",TEAM:"team",COMPANY:"company",SOCIAL:"social"}as const)[row.source.kind as "PERSONAL"]??"personal";
    return [{id:`aggregate:${row.identity}`,aggregateIdentity:row.identity,readOnly:true,allDay,title:row.title??untitled,sourceName:row.source.displayName??undefined,sourceHref:canonicalDestination(row.navigation)??undefined,scope,kind:"event",done:row.state==="DONE"||row.state==="COMPLETED",energy:null,priority:null,startMinutes,endMinutes,durationMinutes:endMinutes-startMinutes} satisfies DayBlock];
  });
}

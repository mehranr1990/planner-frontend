import {describe,it,expect} from "vitest";
import {aggregateDayBlocks,canonicalDestination,uniqueWorkItems} from "./aggregate-model";
import {layerCounts,visibleBlocks} from "@/features/calendar/domain/layers";
import {isBlockDraggable} from "@/features/my-day/drag";
import {configurationCapabilities,configurationRefreshMs} from "@/features/personal/effective-configuration";
import {setPlannerTimeZone} from "@/lib/dates/zone";

import {workItem,calendarItem} from "@/test/c01-fixtures";

describe("canonical aggregate identity and safe source presentation",()=>{
 it("deduplicates source paths but preserves the same UUID in different resource tables",()=>{const goal=workItem("PERSONAL","same"),social=workItem("SOCIAL","same","SOCIAL_GOAL");expect(uniqueWorkItems([goal,goal,social])).toEqual([goal,social]);});
 it.each(["PERSONAL","PROJECT","TEAM","COMPANY","SOCIAL"]as const)("keeps %s projection read-only",kind=>{setPlannerTimeZone("Asia/Tehran");const rows=aggregateDayBlocks([calendarItem(kind,"one")],"2026-10-13","Resource");expect(rows).toHaveLength(1);expect(rows[0].scope).toBe(kind.toLowerCase());expect(rows[0].readOnly).toBe(true);expect(isBlockDraggable(rows[0])).toBe(false);});
 it("retains distinct recurring occurrences and counts multi-day segments only once",()=>{const one={...calendarItem("TEAM","occurrence-one"),startAt:null,endAt:null,startDate:"2026-10-13",endDate:"2026-10-15"};const two={...one,identity:"occurrence-two"};const rows=[...aggregateDayBlocks([one,one,two],"2026-10-13","Resource"),...aggregateDayBlocks([one,two],"2026-10-14","Resource")];expect(rows).toHaveLength(4);expect(layerCounts(rows).team).toBe(2);expect(rows.every(r=>r.allDay)).toBe(true);});
 it("retains Personal resources when an external layer is hidden",()=>{const rows=aggregateDayBlocks([calendarItem("PERSONAL","one"),calendarItem("SOCIAL","two")],"2026-10-13","Resource");expect(visibleBlocks(rows,new Set(["social"]))).toHaveLength(1);});
 it("shows a date-only Task commitment without inventing a timed estimate",()=>{const item={...calendarItem("PROJECT","date-task"),kind:"TASK"as const,startAt:null,endAt:null,startDate:"2026-10-13",dateKind:"DUE"as const};const [row]=aggregateDayBlocks([item],"2026-10-13","Resource");expect(row.allDay).toBe(true);expect(row.taskId).toBeUndefined();});
 it("uses the invited-user preview rather than private group content",()=>{expect(canonicalDestination({method:"GET",path:"/api/v1/social-group-invitations"},"invite")).toBe("/social/invitations/invite");});
 it("maps explicit message references without revealing a message body",()=>{expect(canonicalDestination({method:"GET",path:"/api/v1/conversations/conversation/media-messages/message"})).toBe("/messages/conversation");});
 it.each(["https://outside.test","//outside.test","/api/v1/tasks/../secrets","/api/v1/tasks/task?private=content"])("rejects unsafe descriptor %s",path=>expect(canonicalDestination({method:"GET",path})).toBeNull());
});
describe("effective configuration failure semantics",()=>{
 it("keeps successful missing-definition server defaults distinct from failure",()=>{expect(configurationCapabilities({items:[]},true)).toMatchObject({known:true,tasksEnabled:true,filesEnabled:true,maxBytes:10485760});expect(configurationCapabilities(undefined,true)).toMatchObject({known:false,tasksEnabled:false,filesEnabled:false,maxBytes:null});});
 it("never promotes stale cached enabled capabilities after a failed refresh",()=>expect(configurationCapabilities({items:[]},true,true).tasksEnabled).toBe(false));
 it("refreshes at a known next transition rather than waiting beyond it",()=>{expect(configurationRefreshMs({items:[{nextChangeAt:"2026-12-08T00:00:02Z"}]} as Parameters<typeof configurationRefreshMs>[0],Date.parse("2026-12-08T00:00:00Z"))).toBe(2000);});
});

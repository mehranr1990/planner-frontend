import {screen,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach,describe,it,expect,vi} from "vitest";
import {fakeApi,json,err} from "@/data/api/test-support";
import {createApiPersonalGapServices} from "@/data/api/api-personal-gap-services";
import {createMockRepositories} from "@/data/mock";
import {DataProvider} from "@/data/provider";
import {renderWithProviders} from "@/test/render";
import {preferencesForLocale} from "@/features/preferences/preferences-store";
import {setMockPathname,setMockSearch} from "@/test/setup";
import {calendarItem} from "@/test/c01-fixtures";
import {CalendarScreen} from "./calendar-screen";
import {setPlannerTimeZone} from "@/lib/dates/zone";

const day="2026-10-13";
function renderCalendar(view:string,width:number,locale:"en"|"fa",denied?:()=>boolean){
 setPlannerTimeZone("Asia/Tehran");setMockPathname("/personal/calendar");setMockSearch(`view=${view}&date=1405-07-21`);
 vi.spyOn(window,"matchMedia").mockImplementation(query=>({matches:query.includes("min-width")&&width>=1024,media:query,onchange:null,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){},dispatchEvent:()=>false}));
 const items=(["PROJECT","TEAM","COMPANY","SOCIAL"]as const).map(kind=>calendarItem(kind,kind));
 const api=fakeApi(c=>c.path==="/me/calendar/aggregate"?(denied?.()?err(403):json({items:[...items,items[0]],nextCursor:null,timezone:"Asia/Tehran"})):json({items:[],nextCursor:null}));
 const repo={...createMockRepositories({fixtures:{today:day,tasks:[],blocks:[{id:"personal",title:"Personal native fixture",kind:"event"as const,scope:"personal"as const,start:`${day}T18:00:00+03:30`,end:`${day}T19:00:00+03:30`}]}}),personalGap:createApiPersonalGapServices(api.client)};
 return {api,...renderWithProviders(<DataProvider repositories={repo}><CalendarScreen/></DataProvider>,{preferences:preferencesForLocale(locale)})};
}
afterEach(()=>{window.localStorage.removeItem("mp-calendar-hidden-layers");vi.restoreAllMocks();});
describe("unified Calendar retains mobile selected-day visibility and Personal ownership",()=>{
 it.each(([320,375,390,430,768,1440]).flatMap(width=>(["en","fa"]as const).flatMap(locale=>["day","week","month","agenda"].map(view=>({width,locale,view})))))('renders actual contexts in $view at $width / $locale',async({width,locale,view})=>{
  const {container,api}=renderCalendar(view,width,locale);await screen.findAllByText("Personal native fixture");
  for(const kind of ["PROJECT","TEAM","COMPANY","SOCIAL"]){await waitFor(()=>expect(screen.getAllByText(`${kind} fixture commitment`).some(n=>width>=1024||!n.closest('[data-slot="calendar-side"]'))).toBe(true));}
  expect(container.querySelectorAll('[data-block-id="aggregate:PROJECT"]')).toHaveLength(view==="month"||view==="agenda"?0:view==="week"&&width<1024?1:1);
  expect(api.calls.some(c=>c.path==="/me/calendar/aggregate"&&c.query.timezone==="Asia/Tehran")).toBe(true);expect(api.writes()).toEqual([]);
 });
 it("does not offer Personal editing for an external projection",async()=>{renderCalendar("month",390,"en");await userEvent.click((await screen.findAllByRole("button",{name:/TEAM fixture commitment/}))[0]);expect(screen.queryByRole("button",{name:"Edit event"})).toBeNull();expect(screen.queryByRole("button",{name:"Mark done"})).toBeNull();});
});

import { screen,waitFor } from "@testing-library/react";
import { useQueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach,beforeEach,it,expect,vi } from "vitest";
import type { ReactElement } from "react";
import type { RequestBody } from "@/api/client";
import { fakeApi,json,err } from "@/data/api/test-support";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { setMockSearch } from "@/test/setup";
import { JournalRecords } from "@/features/journal/journal-records";
import { HabitRecords } from "@/features/habits/habit-records";
import { FocusRecords } from "@/features/focus/focus-records";
import { NewCalendarEventForm } from "@/features/calendar/event-dialog";
import { CalendarRecords } from "@/features/calendar/calendar-records";
import { CalendarProvider } from "@/features/calendar/calendar-context";

const empty={items:[],nextCursor:null};
function RefreshFocus(){const client=useQueryClient();return <button onClick={()=>void client.invalidateQueries({queryKey:["focus-session-record","session"]})}>Refresh session fixture</button>;}
function mount(api:ReturnType<typeof fakeApi>,ui:ReactElement){return renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}>{ui}</DataProvider>);}
beforeEach(()=>{HTMLElement.prototype.scrollIntoView=vi.fn();});
afterEach(()=>vi.restoreAllMocks());

it("creates an all-day Event with an exclusive API end date and the account timezone",async()=>{
 const api=fakeApi(()=>json({id:"new-event"}));const close=vi.fn();mount(api,<NewCalendarEventForm initialTitle="Private event" onClose={close}/>);
 await userEvent.click(screen.getByRole("switch",{name:"All-day Event"}));await userEvent.click(screen.getByRole("button",{name:"Save"}));await waitFor(()=>expect(close).toHaveBeenCalledOnce());
 const call=api.calls[0]!;expect(call.path).toBe("/calendar/events");expect(call.key).toBeTruthy();const body=call.body as RequestBody<"/api/v1/calendar/events","post">;expect(body.schedule).toMatchObject({kind:"ALL_DAY",timezone:"Asia/Tehran"});if(body.schedule.kind!=="ALL_DAY")throw new Error("Expected all-day schedule");expect(Date.parse(body.schedule.endDate)-Date.parse(body.schedule.startDate)).toBe(86400000);
});

it("edits an existing all-day Time Block without converting it to a timed interval",async()=>{
 const block={id:"block",title:"All-day block",revision:8,status:"ACTIVE",taskId:null,schedule:{kind:"ALL_DAY",timezone:"Asia/Tehran",startDate:"2026-12-05",endDate:"2026-12-07"}};
 const api=fakeApi(c=>c.path==="/calendar/time-blocks"?json({items:[block],nextCursor:null}):c.path==="/calendar/time-blocks/block"?json(block):c.path.endsWith("/shared-task")?json({revision:8,availability:"UNLINKED",link:null}):json(empty));
 mount(api,<CalendarProvider><CalendarRecords/></CalendarProvider>);
 await userEvent.click(screen.getByRole("button",{name:"Event and Time Block records"}));await userEvent.click(await screen.findByRole("button",{name:/All-day block/}));
 expect(await screen.findByText(/Only the information and Task link/)).toBeInTheDocument();expect(screen.getByLabelText("Start time")).toBeDisabled();
 await userEvent.click(screen.getByRole("button",{name:/^Save$/}));await waitFor(()=>expect(api.writes()).toEqual(["PATCH /calendar/time-blocks/block"]));
 const write=api.calls.find(c=>c.method==="PATCH")!;expect(write.ifMatch).toBe('"8"');expect(write.body).not.toHaveProperty("schedule");expect(write.body).toEqual({title:"All-day block",taskId:null});
});

it("edits the selected freeform Journal identity rather than a different record on the same day",async()=>{
 setMockSearch("entry=chosen");let row={id:"chosen",revision:6,title:"Private record",localDate:"2026-12-05",kind:"FREEFORM",deleted:false,content:{format:"MARKDOWN",version:1,content:"Original"}};
 const api=fakeApi(c=>{if(c.path==="/journal/entries/chosen"){if(c.method==="PATCH")row={...row,...c.body,revision:7};return json(row);}return json(empty);});mount(api,<JournalRecords day="2026-12-05"/>);
 await userEvent.click(await screen.findByRole("button",{name:"Edit this Journal record"}));const content=screen.getByRole("textbox",{name:"Markdown content"});await userEvent.clear(content);await userEvent.type(content,"Revised private content");await userEvent.click(screen.getByRole("button",{name:"Save"}));
 await waitFor(()=>expect(api.writes()).toEqual(["PATCH /journal/entries/chosen"]));const write=api.calls.find(c=>c.method==="PATCH")!;expect(write.ifMatch).toBe('"6"');expect(write.body).toMatchObject({content:{content:"Revised private content"}});
});

it("displays effective Habit interval details and voids REST without changing recorded logs",async()=>{
 let rest={id:"rest",revision:3,kind:"REST",localDate:"2026-12-05",value:null,state:"RECORDED"};
 const api=fakeApi(c=>{if(c.path.endsWith("/schedules"))return json({items:[{id:"schedule",effectiveFrom:"2026-12-01",target:"2",status:"ACTIVE",timezone:"Asia/Tehran",schedule:{startDate:"2026-12-01",rule:{kind:"INTERVAL",days:3}}}],nextCursor:null});if(c.path.endsWith("/stats"))return json({currentStreak:1,longestStreak:2,due:3,completed:1,skipped:0,missed:0,pending:2,completionRate:{numerator:1,denominator:3}});if(c.path==="/habits/h")return json({revision:8,unit:"COUNT"});if(c.path==="/habits/h/entries")return json({items:[rest],nextCursor:null});if(c.path==="/habits/h/entries/rest"){if(c.method==="PATCH")rest={...rest,state:"VOID",revision:4};return json(rest);}return json(empty);});
 vi.spyOn(window,"confirm").mockReturnValue(true);mount(api,<HabitRecords id="h"/>);await userEvent.click(screen.getByRole("button",{name:"Habit statistics and records"}));expect(await screen.findByText(/Every 3 days/)).toBeInTheDocument();await userEvent.click(await screen.findByRole("button",{name:/Rest/}));expect(await screen.findByText(/REST is neutral/)).toBeInTheDocument();expect(screen.queryByRole("textbox",{name:"Corrected value"})).not.toBeInTheDocument();await userEvent.click(screen.getByRole("button",{name:"Void entry"}));await waitFor(()=>expect(api.writes()).toEqual(["PATCH /habits/h/entries/rest"]));expect(api.calls.find(c=>c.method==="PATCH")?.body).toEqual({habitRevision:8,void:true});
});

it("retries an uncertain Focus command with the original revision after a background refresh",async()=>{
 let revision=2,attempts=0;const api=fakeApi(c=>{if(c.method==="POST"){attempts++;revision=3;return attempts===1?err(503):json({...session,revision,state:"PAUSED"});}if(c.path==="/focus/sessions/session")return json({...session,revision});if(c.path==="/focus/sessions")return json({items:[session],nextCursor:null});return json(empty);});
 const session={id:"session",title:"Server session",revision:2,state:"RUNNING",phase:"WORK",mode:"STOPWATCH",workMs:0,breakMs:0,activeMs:0,recovery:{confirmedAt:"2026-12-05T00:00:00Z"},recoveryState:"HEALTHY"};
 mount(api,<><FocusRecords/><RefreshFocus/></>);
 await userEvent.click(screen.getByRole("button",{name:"Server Focus sessions and time history"}));
 await userEvent.click(await screen.findByRole("button",{name:/Server session · Running/}));
 await userEvent.click(await screen.findByRole("button",{name:"Pause"}));await screen.findByText("This action could not be completed.");
 await userEvent.click(screen.getByRole("button",{name:"Refresh session fixture"}));
 await waitFor(()=>expect(api.calls.filter(c=>c.path==="/focus/sessions/session").length).toBeGreaterThan(1));
 await userEvent.click(screen.getByRole("button",{name:"Retry the same command"}));
 await waitFor(()=>expect(api.writes()).toHaveLength(2));
 const writes=api.calls.filter(c=>c.method==="POST");expect(writes[1]!.key).toBe(writes[0]!.key);expect(writes.map(c=>c.ifMatch)).toEqual(['"2"','"2"']);expect(writes.map(c=>c.body)).toEqual([{action:"PAUSE"},{action:"PAUSE"}]);
});

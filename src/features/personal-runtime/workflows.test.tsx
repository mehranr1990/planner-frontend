import { screen,waitFor,within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach,beforeEach,describe,it,expect,vi } from "vitest";
import type { ReactElement } from "react";
import { fakeApi,json,err } from "@/data/api/test-support";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { setMockPathname,routerPush } from "@/test/setup";
import { SupportScreen } from "@/features/support/support-screen";
import { ReportAction } from "@/features/support/moderation-reports";
import { CommunicationsPreferences,CommunicationsPanel } from "@/features/personal-services/communications-panel";
import { RolloverDialog } from "@/features/shutdown/rollover-dialog";
import { FocusRecords } from "@/features/focus/focus-records";
import { EvidencePanel } from "./evidence-panel";
import type { Task } from "@/data/domain";

function mount(api:ReturnType<typeof fakeApi>,ui:ReactElement){const repos={...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)};return renderWithProviders(<DataProvider repositories={repos}>{ui}</DataProvider>);}
afterEach(()=>vi.restoreAllMocks());
beforeEach(()=>{HTMLElement.prototype.scrollIntoView=vi.fn();});
const empty={items:[],nextCursor:null};
describe("approved Personal workflows use actual typed transports",()=>{
 it("creates a support ticket in a selected active queue and preserves its full message",async()=>{
  const api=fakeApi(c=>c.path==="/support/queues"?json({items:[{id:"queue",name:"Customer support",active:true,revision:1,slaMinutes:60}]}):c.method==="POST"?json({id:"created"}):json(empty));
  setMockPathname("/personal/support");mount(api,<SupportScreen/>);
  await userEvent.click(screen.getByRole("button",{name:"New ticket"}));
  await userEvent.click(await screen.findByRole("combobox",{name:"Queue"}));await userEvent.click(await screen.findByRole("option",{name:"Customer support"}));
  await userEvent.type(screen.getByRole("textbox",{name:"Category"}),"access");await userEvent.type(screen.getByRole("textbox",{name:"Subject"}),"Cannot open a Note");await userEvent.type(screen.getByRole("textbox",{name:"Message"}),"Full private description\nSecond line");
  await userEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(routerPush).toHaveBeenCalledWith("/personal/support?ticket=created"));
  const write=api.calls.find(c=>c.method==="POST")!;expect(write.path).toBe("/support/tickets");expect(write.body).toEqual({queueId:"queue",subject:"Cannot open a Note",category:"access",body:"Full private description\nSecond line"});expect(write.key).toBeTruthy();
 });
 it("requires explicit report submission and never copies a Task attachment",async()=>{
  vi.spyOn(window,"confirm").mockReturnValue(true);const api=fakeApi(c=>c.path==="/moderation/reports"&&c.method==="POST"?json({id:"owned-report"}):c.path==="/moderation/reasons"?json(empty):err(404));mount(api,<ReportAction kind="TASK" id="owned-task"/>);
  await userEvent.click(screen.getByRole("button",{name:"Content actions"}));await userEvent.click(await screen.findByRole("menuitem",{name:"Report content"}));
  await userEvent.type(await screen.findByRole("textbox",{name:"Report reason"}),"privacy");await userEvent.type(screen.getByRole("textbox",{name:"Description"}),"Review this resource");expect(api.writes()).toHaveLength(0);
  await userEvent.click(screen.getByRole("button",{name:"Submit report"}));expect(await screen.findByText("Report submitted.")).toBeInTheDocument();expect(api.writes()).toEqual(["POST /moderation/reports"]);expect(api.calls.find(c=>c.method==="POST")!.body).toEqual({kind:"TASK",targetId:"owned-task",category:"privacy",description:"Review this resource"});
 });
 it("discloses a separately selected evidence file only after consent",async()=>{
  const upload=vi.fn(async()=>({}));mount(fakeApi(()=>json(empty)),<EvidencePanel items={[]} upload={upload} download={async()=>new Blob()} onSaved={async()=>{}}/>);
  const file=new File(["proof"],"proof.txt",{type:"text/plain"});Object.defineProperty(file,"arrayBuffer",{value:async()=>new TextEncoder().encode("proof").buffer});await userEvent.upload(screen.getByLabelText("Choose evidence"),file);
  expect(screen.getByRole("button",{name:"Upload selected evidence"})).toBeDisabled();expect(upload).not.toHaveBeenCalled();await userEvent.click(screen.getByRole("checkbox",{name:/I consent to disclose/}));await userEvent.click(screen.getByRole("button",{name:"Upload selected evidence"}));await waitFor(()=>expect(upload).toHaveBeenCalledOnce());expect(upload.mock.calls[0]).toEqual([{filename:"proof.txt",mediaType:"text/plain",base64:"cHJvb2Y="},expect.any(String)]);
 });
 it("keeps communications preferences independent and sends their own revision",async()=>{
  let row={kind:"DIRECT",inApp:true,email:false,webPush:false,revision:7};const api=fakeApi(c=>{if(c.method==="PATCH"){row={...row,...c.body,revision:8};return json(row);}return json({items:[row]});});mount(api,<CommunicationsPreferences/>);
  const direct=await screen.findByRole("group",{name:"Direct"});await userEvent.click(within(direct).getByRole("switch",{name:"Email"}));await waitFor(()=>expect(api.writes()).toEqual(["PATCH /communications/preferences"]));expect(api.calls.find(c=>c.method==="PATCH")?.body).toEqual({kind:"DIRECT",inApp:true,email:true,webPush:false,revision:7});
 });
 it("reads communications bodies and saves the authoritative read state",async()=>{
  let readAt:string|null=null;const api=fakeApi(c=>{if(c.method==="POST"){readAt="2026-12-05T00:00:00Z";return json({id:"message",readAt});}return json({items:[{id:"message",subject:"Announcement",body:"Owner message",kind:"SYSTEM",canonicalKind:"SECURITY",readAt}],nextCursor:null});});mount(api,<CommunicationsPanel/>);await userEvent.click(await screen.findByRole("button",{name:/Announcement/}));expect(screen.getByText("Owner message")).toBeInTheDocument();await userEvent.click(screen.getByRole("button",{name:"Mark as read"}));await waitFor(()=>expect(screen.queryByRole("button",{name:"Mark as read"})).not.toBeInTheDocument());expect(api.writes()).toEqual(["POST /communications/inbox/message/read"]);
 });
 it("rolls over only the selected routed subset and retries an uncertain response with the same key",async()=>{
  vi.spyOn(window,"confirm").mockReturnValue(true);let attempts=0;const api=fakeApi(c=>{if(c.path.endsWith("/preview"))return json({sourceRevision:7,targetRevision:9,settingsRevision:11,items:["a","b","unrouted"].map(taskId=>({taskId,taskRevision:4,itemRevision:3,disposition:"READY",plannedMinutes:30}))});if(c.path.endsWith("/commit")){if(++attempts===1)return err(503);return json({items:[{taskId:"a",outcome:"APPLIED",reason:null}]});}return err(404);});const complete=vi.fn(async()=>{});mount(api,<RolloverDialog fromDate="2026-12-04" groups={[{toDate:"2026-12-05",ids:["a","b"]}]} tasks={[{id:"a",title:"Task A"},{id:"b",title:"Task B"}]as Task[]} onClose={()=>{}} onComplete={complete}/>);
  await userEvent.click(await screen.findByRole("checkbox",{name:"Task B"}));expect(screen.getAllByRole("checkbox")).toHaveLength(2);await userEvent.click(screen.getByRole("button",{name:"Confirm selected moves"}));await screen.findByText("This action could not be completed.");expect(attempts).toBe(1);await userEvent.click(screen.getByRole("button",{name:"Confirm selected moves"}));await userEvent.click(await screen.findByRole("button",{name:"Continue shutdown with applied items"}));expect(complete).toHaveBeenCalledWith(["a"],{a:4});const commits=api.calls.filter(c=>c.path.endsWith("/commit"));expect(commits[0]!.key).toBe(commits[1]!.key);expect(commits[0]!.body).toEqual({fromDate:"2026-12-04",toDate:"2026-12-05",mode:"MOVE",sourceRevision:7,targetRevision:9,settingsRevision:11,items:[{taskId:"a",taskRevision:4,itemRevision:3}]});
 });
 it.each([true,false])("uses the correct Focus lifecycle for recoverable=%s without a manual time write",async(recoverable)=>{
  let dto={id:"session",revision:2,revisionId:"r2",title:"Server session",mode:"STOPWATCH",state:"RUNNING",phase:"WORK",workMs:60000,breakMs:0,activeMs:60000,elapsedMs:60000,recoveryState:"HEALTHY",...(recoverable?{recovery:{confirmedAt:"2026-12-05T00:00:00Z"}}:{})};const api=fakeApi(c=>{if(c.method==="POST"){dto={...dto,revision:3,state:"PAUSED"};return json(dto);}if(c.path==="/focus/sessions/session")return json(dto);if(c.path==="/focus/sessions")return json({items:[dto],nextCursor:null});return json(empty);});mount(api,<FocusRecords/>);await userEvent.click(screen.getByRole("button",{name:"Server Focus sessions and time history"}));await userEvent.click(await screen.findByRole("button",{name:/Server session · Running/}));await userEvent.click(await screen.findByRole("button",{name:"Pause"}));await waitFor(()=>expect(api.writes()).toHaveLength(1));const write=api.calls.find(c=>c.method==="POST")!;expect(write.path).toBe(`/focus/sessions/session/${recoverable?"recovery":"pause"}`);expect(write.ifMatch).toBe('"2"');expect(write.body).toEqual(recoverable?{action:"PAUSE"}:{});expect(write.key).toBeTruthy();expect(api.calls.some(c=>c.path==="/time-entries"&&c.method==="POST")).toBe(false);
 });
});

/** Render existing components with synthetic adapters for static browser inspection; no application E2E. */
import fs from "node:fs";
import {screen,cleanup,waitFor} from "@testing-library/react";
import {it,expect} from "vitest";
import userEvent from "@testing-library/user-event";
import {fakeApi,json} from "@/data/api/test-support";
import {createApiPersonalGapServices} from "@/data/api/api-personal-gap-services";
import {createMockRepositories} from "@/data/mock";
import {DataProvider} from "@/data/provider";
import {renderWithProviders} from "@/test/render";
import {setMockPathname,setMockSearch} from "@/test/setup";
import {preferencesForLocale} from "@/features/preferences/preferences-store";
import {CalendarScreen} from "@/features/calendar/calendar-screen";
import {UnifiedWorkScreen} from "@/features/personal-work/unified-work";
import {SupportScreen} from "@/features/support/support-screen";
import {EvidencePanel} from "@/features/personal-runtime/evidence-panel";
import {VoiceCleanupStatus} from "@/features/inbox/voice-cleanup-status";
import {CommunicationsPanel} from "@/features/personal-services/communications-panel";
import {calendarItem,workItem} from "@/test/c01-fixtures";
const directory="test-results/personal-c01-c12/viewports",day="2026-10-13";
const workload={from:day,to:"2026-10-20",timezone:"Asia/Tehran",eligibleTaskCount:5,scheduledTaskCount:2,estimatedTaskCount:2,unestimatedTaskCount:3,unscheduledTaskCount:3,estimatedMinutes:90,reservedMinutes:60};
it("exports representative real components for RTL/LTR browser DOM inspection",async()=>{
 fs.mkdirSync(directory,{recursive:true});
 const records=(["PROJECT","TEAM","COMPANY","SOCIAL"]as const).map(kind=>calendarItem(kind,kind));
 const api=fakeApi(c=>{
  if(c.path==="/me/calendar/aggregate")return json({items:records,nextCursor:null,timezone:"Asia/Tehran"});
  if(c.path==="/me/work/aggregate")return json({items:(["PERSONAL","PROJECT","TEAM","COMPANY","SOCIAL"]as const).map(k=>workItem(k,k,k==="SOCIAL"?"SOCIAL_GOAL":"GOAL")),nextCursor:null,sourceState:"CURRENT_AUTHORIZED_SOURCES"});
  if(c.path==="/me/work/workload")return json(workload);
  if(c.path==="/support/queues")return json({items:[{id:"queue",name:"Fixture support queue",active:true}]});
  if(c.path==="/support/categories")return json({items:[{id:"category",name:"Fixture category",enabled:true,archivedAt:null,position:0,translations:[]}],nextCursor:null});
  if(c.path==="/communications/inbox")return json({items:[{id:"communication",subject:"Fixture system communication",body:"Synthetic authorized content",kind:"SYSTEM",canonicalKind:"SECURITY",readAt:null}],nextCursor:null,nextFilterCursor:null});
  if(c.path.includes("voice-cleanup"))return json({items:[{id:"operation",state:"FAILED",captureId:"capture",fileId:"voice",attempts:5,failureCode:null}],truncated:false});
  return json({items:[],nextCursor:null});
 });
 const repositories={...createMockRepositories({fixtures:{today:day,tasks:[],blocks:[{id:"personal",title:"Personal native fixture",kind:"event"as const,scope:"personal"as const,start:`${day}T18:00:00+03:30`,end:`${day}T19:00:00+03:30`}]}}),personalGap:createApiPersonalGapServices(api.client)};
 const save=(name:string,locale:"en"|"fa",html:string)=>fs.writeFileSync(`${directory}/${locale}-${name}.html`,`<!doctype html><html lang="${locale}" dir="${locale==="fa"?"rtl":"ltr"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="render.css"><body class="bg-canvas p-3"><main>${html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,"")}</main></body></html>`);
 for(const locale of ["en","fa"]as const){
  const mount=(ui:React.ReactElement)=>renderWithProviders(<DataProvider repositories={repositories}>{ui}</DataProvider>,{preferences:preferencesForLocale(locale)});
  for(const view of ["day","week","month","agenda"]){setMockPathname("/personal/calendar");setMockSearch(`view=${view}&date=1405-07-21`);const result=mount(<CalendarScreen/>);await waitFor(()=>{if(!screen.queryAllByText("TEAM fixture commitment").length)throw new Error("fixture pending");});save(view,locale,result.container.innerHTML);cleanup();}
  setMockPathname("/personal/work");setMockSearch("resourceKind=GOAL");let result=mount(<UnifiedWorkScreen/>);await screen.findByText("SOCIAL fixture goal");save("work",locale,result.container.innerHTML);cleanup();
  setMockPathname("/personal/support");setMockSearch("");result=mount(<SupportScreen/>);await userEvent.click(screen.getAllByRole("button")[2]);await waitFor(()=>expect(screen.getAllByRole("combobox").length).toBeGreaterThan(0));save("support",locale,result.container.innerHTML);cleanup();
  result=mount(<EvidencePanel items={[{id:"one",filename:"pending-proof.txt",size:5,status:"SCAN_PENDING",downloadEligible:false},{id:"two",filename:"available-proof.txt",size:5,status:"AVAILABLE",downloadEligible:true},{id:"three",filename:"unavailable-proof.txt",size:5,status:"UNAVAILABLE",downloadEligible:false}]} upload={async()=>({})} download={async()=>new Blob()} onSaved={async()=>{}}/>);save("evidence",locale,result.container.innerHTML);cleanup();
  result=mount(<VoiceCleanupStatus captureId="capture"/>);await waitFor(()=>{if(!result.container.textContent?.includes(locale==="en"?"Cleanup failed":"پاک‌سازی ناموفق"))throw new Error("pending");});save("voice",locale,result.container.innerHTML);cleanup();
  result=mount(<CommunicationsPanel/>);await screen.findByText(/Fixture system communication/);save("communications",locale,result.container.innerHTML);cleanup();
 }
},30000);

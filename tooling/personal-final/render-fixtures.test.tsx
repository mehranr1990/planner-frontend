/** Static component rendering only: no browser interactions or application E2E. */
import fs from "node:fs";
import { screen,waitFor,cleanup } from "@testing-library/react";
import { it } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { fakeApi,json } from "@/data/api/test-support";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { setMockPathname,setMockSearch } from "@/test/setup";
import { CalendarScreen } from "@/features/calendar/calendar-screen";
import { NotesScreen } from "@/features/notes/notes-screen";
import { SupportScreen } from "@/features/support/support-screen";
import type { TimeBlock } from "@/data/domain";

const directory="test-results/personal-final/viewports";
const day="2026-10-13";
const blocks:TimeBlock[]=[{id:"timed",title:"Personal timed visibility",scope:"personal",kind:"event",start:`${day}T18:00:00+03:30`,end:`${day}T19:00:00+03:30`},{id:"all-day",title:"Personal all-day visibility",scope:"personal",kind:"event",allDay:true,start:`${day}T00:00:00+03:30`,end:"2026-10-14T00:00:00+03:30"}];
function save(name:string,locale:"en"|"fa",html:string){
 const script=`const visible=n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=="hidden"};window.addEventListener("load",()=>{const text=[...document.querySelectorAll("body *")].filter(n=>n.children.length===0&&visible(n)).map(n=>n.textContent).join(" ");document.querySelector("#evidence").textContent=JSON.stringify({scrollWidth:document.documentElement.scrollWidth,viewport:innerWidth,dir:document.documentElement.dir,timed:text.includes("Personal timed visibility"),allDay:text.includes("Personal all-day visibility"),note:text.includes("Mobile editor fixture"),support:text.includes("Support fixture ticket")})});`;
 fs.writeFileSync(`${directory}/${locale}-${name}.html`,`<!doctype html><html lang="${locale}" dir="${locale==="fa"?"rtl":"ltr"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="render.css"><body class="bg-canvas p-3"><main>${html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,"")}</main><pre id="evidence" hidden></pre><script>${script}</script></body></html>`);
}
it("exports the real components for static browser viewport inspection",async()=>{
 fs.mkdirSync(directory,{recursive:true});
 for(const locale of ["en","fa"]as const){
  for(const view of ["day","week","month","agenda"]){
   setMockPathname("/personal/calendar");setMockSearch(`view=${view}&date=1405-07-21`);
   const repo=createMockRepositories({fixtures:{today:day,tasks:[],blocks}});
   const result=renderWithProviders(<DataProvider repositories={repo}><CalendarScreen/></DataProvider>,{preferences:preferencesForLocale(locale)});
   await waitFor(()=>{if(!screen.queryAllByText("Personal timed visibility").length)throw new Error("fixture not ready");});
   save(view,locale,result.container.innerHTML);cleanup();
  }
  const api=fakeApi(c=>c.path==="/notes/n"?json({id:"n",title:"Mobile editor fixture",revision:1,state:"ACTIVE",content:{format:"MARKDOWN",version:1,content:"Private fixture content for RTL and LTR layout"},folderId:null}):c.path==="/support/tickets"?json({items:[{id:"t",subject:"Support fixture ticket",state:"WAITING_FOR_SUPPORT",revision:1}],nextCursor:null}):json({items:[],nextCursor:null}));
  const repo={...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)};
  setMockSearch("");setMockPathname("/personal/notes/n");
  let result=renderWithProviders(<DataProvider repositories={repo}><NotesScreen noteId="n"/></DataProvider>,{preferences:preferencesForLocale(locale)});
  await screen.findByDisplayValue("Mobile editor fixture");save("notes",locale,result.container.innerHTML);cleanup();
  setMockPathname("/personal/support");result=renderWithProviders(<DataProvider repositories={repo}><SupportScreen/></DataProvider>,{preferences:preferencesForLocale(locale)});
  await screen.findByText("Support fixture ticket");save("support",locale,result.container.innerHTML);cleanup();
 }
},30000);

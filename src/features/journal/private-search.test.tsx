import { screen,waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe,it,expect } from "vitest";
import { DataProvider } from "@/data/provider";
import { fakeApi,json } from "@/data/api/test-support";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { createMockRepositories } from "@/data/mock";
import { renderWithProviders } from "@/test/render";
import { routerPush,setMockPathname } from "@/test/setup";
import { DEFAULT_PLANNER_SETTINGS } from "@/features/planner-settings/planner-settings";
import { CommandPalette } from "@/components/shell/command-palette";
describe("B07 private source opt-in and authoritative Journal routing",()=>{
 it("opens the actual Journal localDate path and selected record, never createdAt",async()=>{
  const api=fakeApi(c=>json({items:c.query.includeJournal==="true"?[{kind:"JOURNAL",id:"journal-entry",title:"Private recollection",snippet:"Chosen private result",revision:2,localDate:"2026-10-13",createdAt:"2026-12-05T00:00:00Z"}]:[],nextCursor:null}));setMockPathname("/personal/tasks");renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}><CommandPalette open onOpenChange={()=>{}}/></DataProvider>);await userEvent.type(screen.getByRole("combobox"),"recollection");await waitFor(()=>expect(api.calls).toHaveLength(1));expect(api.calls[0]!.query).toMatchObject({includeJournal:"false",includeMood:"false"});expect(api.calls[0]!.query.types).not.toMatch(/JOURNAL|MOOD/);await userEvent.click(screen.getByRole("switch",{name:"Include private Journal"}));await userEvent.click(await screen.findByRole("option",{name:/Private recollection/}));expect(routerPush).toHaveBeenCalledWith("/personal/journal/2026-10-13?entry=journal-entry");expect(api.calls.at(-1)!.query.includeMood).toBe("false");expect(api.calls.every(c=>c.method==="GET"&&c.path==="/search/personal")).toBe(true);
 });
 it.each(["hidden","locked"]as const)("keeps private sources excluded when %s",async(policy)=>{
  const api=fakeApi(()=>json({items:[],nextCursor:null}));setMockPathname("/personal/tasks");renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}><CommandPalette open onOpenChange={()=>{}}/></DataProvider>,{plannerSettings:{...DEFAULT_PLANNER_SETTINGS,modules:{...DEFAULT_PLANNER_SETTINGS.modules,journal:policy!=="hidden"},privacy:{...DEFAULT_PLANNER_SETTINGS.privacy,journalLock:policy==="locked"}}});await userEvent.type(screen.getByRole("combobox"),"private");await waitFor(()=>expect(api.calls).toHaveLength(1));expect(screen.queryByRole("switch",{name:"Include private Journal"})).not.toBeInTheDocument();expect(screen.queryByRole("switch",{name:"Include private Mood"})).not.toBeInTheDocument();expect(api.calls[0]!.query).toMatchObject({includeJournal:"false",includeMood:"false"});
 });
});

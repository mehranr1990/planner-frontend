import { screen,waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it,expect,vi } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { fakeApi,json } from "@/data/api/test-support";
import { DataProvider } from "@/data/provider";
import { MyDayProvider } from "@/features/my-day/my-day-context";
import { renderWithProviders } from "@/test/render";
import type { Task } from "@/data/domain";
import { useShutdown } from "./use-shutdown";

const tasks:Task[]=["a","b"].map(id=>({id,title:`Task ${id}`,date:"2026-12-05",time:null,status:"open",scope:"personal",priority:null,energy:null,durationMinutes:30}));
function Probe(){const s=useShutdown();return <><p>{s.status}</p><button disabled={s.status!=="ready"||s.finishing} onClick={()=>void s.finishRollover(["a","b"],{a:2,b:2})}>Apply confirmed rollover</button><button disabled={s.finishing} onClick={()=>void s.finish()}>Continue remaining steps</button><p>{s.finished?"Closed":"Open"}</p></>;}

it("keeps a partial rollover receipt and confirms fresh Task state before retrying only unfinished writes",async()=>{
 const repo=createMockRepositories({fixtures:{today:"2026-12-05",tasks,blocks:[]}});let firstB=true;
 const update=vi.fn(async(id:string)=>{if(id==="b"&&firstB){firstB=false;throw new Error("connection lost");}return tasks.find(t=>t.id===id)!;});repo.tasks.updateScheduleAtRevision=update;
 const api=fakeApi(()=>json({id:"b",title:"Task b changed",revision:9,scheduledDate:"2026-12-07"}));
 const confirm=vi.spyOn(window,"confirm").mockReturnValue(false);
 renderWithProviders(<DataProvider repositories={{...repo,personalGap:createApiPersonalGapServices(api.client)}}><MyDayProvider syncUrl={false} now="2026-12-05T18:00:00+03:30"><Probe/></MyDayProvider></DataProvider>);
 await screen.findByText("ready");await userEvent.click(screen.getByRole("button",{name:"Apply confirmed rollover"}));
 await waitFor(()=>expect(update).toHaveBeenCalledTimes(2));expect(screen.getByText("Open")).toBeInTheDocument();
 await userEvent.click(screen.getByRole("button",{name:"Continue remaining steps"}));
 await waitFor(()=>expect(confirm).toHaveBeenCalledOnce());expect(update).toHaveBeenCalledTimes(2);expect(confirm.mock.calls[0]![0]).toContain("Task b changed");
 confirm.mockReturnValue(true);await userEvent.click(screen.getByRole("button",{name:"Continue remaining steps"}));
 await screen.findByText("Closed");expect(update.mock.calls.map(c=>c[0])).toEqual(["a","b","b"]);
 expect(update).toHaveBeenLastCalledWith("b",{date:"2026-12-06",time:null},9);
 expect(api.calls.filter(c=>c.method!=="GET")).toHaveLength(0);confirm.mockRestore();
});

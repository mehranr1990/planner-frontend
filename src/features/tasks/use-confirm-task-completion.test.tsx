import { screen,waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach,it,expect,vi } from "vitest";
import { DataProvider } from "@/data/provider";
import { createMockRepositories } from "@/data/mock";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { fakeApi,json,err } from "@/data/api/test-support";
import { renderWithProviders } from "@/test/render";
import { useConfirmTaskCompletion } from "./use-confirm-task-completion";
import { ChildTasksPanel } from "./detail/child-tasks-panel";
import type { Task } from "@/data/domain";
function Probe({complete}:{complete():void}){const confirm=useConfirmTaskCompletion();return <button onClick={async()=>{if(await confirm("parent"))complete();}}>Complete parent</button>;}
afterEach(()=>vi.restoreAllMocks());
it("shows independent child status, priority, energy, context and account-zone due date",async()=>{
 const child={id:"child",title:"Independent child",status:"IN_PROGRESS",priority:"HIGH",energy:"LOW",context:"DEEP_WORK",scheduledDate:"2026-12-05",dueAt:"2026-12-05T22:00:00Z"};
 const api=fakeApi(()=>json({items:[child],nextCursor:null}));const parent:Task={id:"parent",title:"Parent",scope:"personal",status:"open",priority:null,energy:null,date:null,time:null,durationMinutes:null};
 renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}><ChildTasksPanel task={parent} onContext={()=>{}}/></DataProvider>);
 const link=await screen.findByRole("link",{name:"Independent child"});expect(link).toHaveAttribute("href","/personal/tasks/child");
 const row=link.closest("li")!;expect(row).toHaveTextContent("In progress");expect(row).toHaveTextContent("High");expect(row).toHaveTextContent("Low");expect(row).toHaveTextContent(/Due date:.*6 Dec/);
});
it("checks every page and respects cancellation for an unfinished independent child",async()=>{
 const complete=vi.fn();const confirm=vi.spyOn(window,"confirm").mockReturnValue(false);const api=fakeApi(c=>json(c.query.cursor?{items:[{id:"open",status:"TODO"}],nextCursor:null}:{items:[{id:"done",status:"DONE"}],nextCursor:"next"}));
 renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}><Probe complete={complete}/></DataProvider>);
 await userEvent.click(screen.getByRole("button"));await waitFor(()=>expect(confirm).toHaveBeenCalledOnce());expect(complete).not.toHaveBeenCalled();expect(api.calls.map(c=>c.query.cursor)).toEqual([undefined,"next"]);
 confirm.mockReturnValue(true);await userEvent.click(screen.getByRole("button"));await waitFor(()=>expect(complete).toHaveBeenCalledOnce());
});
it("does not complete when child eligibility cannot be read",async()=>{
 const complete=vi.fn();const api=fakeApi(()=>err(403));renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}><Probe complete={complete}/></DataProvider>);
 await userEvent.click(screen.getByRole("button"));await waitFor(()=>expect(api.calls).toHaveLength(1));expect(complete).not.toHaveBeenCalled();
});

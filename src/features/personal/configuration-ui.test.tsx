import {screen,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {describe,it,expect,vi} from "vitest";
import type {ApiClient} from "@/api/client";
import {fakeApi,json,err} from "@/data/api/test-support";
import {renderWithProviders} from "@/test/render";
import {TaskWriteBoundary} from "./task-module-boundary";
import {useEffectiveConfiguration} from "./use-effective-configuration";
const runtime=vi.hoisted(()=>({client:null as ApiClient|null}));
vi.mock("@/api/runtime",()=>({isLiveApi:()=>true,getApiClient:()=>runtime.client!}));
vi.mock("@/features/auth/account-provider",()=>({useAccount:()=>({session:{user:{id:"configuration-actor"}},space:{id:"configuration-space"}})}));
function Probe(){const q=useEffectiveConfiguration();return <><TaskWriteBoundary><button>Create Task</button></TaskWriteBoundary><button disabled={!q.filesEnabled}>Upload file</button><button>Authorized cleanup</button><button onClick={()=>void q.refetch()}>Refresh configuration</button></>;}
describe("effective platform configuration actual transport and UI admission",()=>{
 it("disables Task/file writes while preserving independent authorized cleanup",async()=>{const api=fakeApi(()=>json({items:[{key:"modules.tasks.enabled",value:false,nextChangeAt:null},{key:"modules.files.enabled",value:false,nextChangeAt:null}]}));runtime.client=api.client;renderWithProviders(<Probe/>);await screen.findByText(/Task changes are unavailable/);expect(screen.getByRole("button",{name:"Create Task"})).toBeDisabled();expect(screen.getByRole("button",{name:"Upload file"})).toBeDisabled();expect(screen.getByRole("button",{name:"Authorized cleanup"})).toBeEnabled();expect(api.calls[0].query).toEqual({workspaceId:"configuration-space",clientVersion:"1"});});
 it("removes previously enabled write controls when configuration refresh fails",async()=>{let failed=false;const api=fakeApi(()=>failed?err(503):json({items:[]}));runtime.client=api.client;renderWithProviders(<Probe/>);await waitFor(()=>expect(screen.getByRole("button",{name:"Create Task"})).toBeEnabled());failed=true;await userEvent.click(screen.getByRole("button",{name:"Refresh configuration"}));await screen.findByText(/Effective configuration could not be confirmed/);expect(screen.getByRole("button",{name:"Create Task"})).toBeDisabled();expect(screen.getByRole("button",{name:"Upload file"})).toBeDisabled();expect(api.writes()).toEqual([]);});
});

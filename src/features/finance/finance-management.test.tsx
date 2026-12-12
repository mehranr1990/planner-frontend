import { screen,waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { DataProvider } from "@/data/provider";
import { fakeApi,json,err } from "@/data/api/test-support";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { createMockRepositories } from "@/data/mock";
import { renderWithProviders } from "@/test/render";
import { exactFinanceAmount } from "./finance-management";
import { FinanceLedger } from "./finance-ledger";
vi.mock("@/data/clock", async importOriginal => ({ ...await importOriginal<typeof import("@/data/clock")>(), getPlannerToday: () => "2026-10-13" }));
beforeEach(()=>{HTMLElement.prototype.scrollIntoView=vi.fn();vi.spyOn(window,"confirm").mockReturnValue(true);});afterEach(()=>vi.restoreAllMocks());
const empty={items:[],nextCursor:null};
const accounts=[{id:"a",name:"Source",currency:"IRR",scale:0,revision:1,archived:false,balance:"0"},{id:"b",name:"Destination",currency:"IRR",scale:0,revision:1,archived:false,balance:"0"}];
function mount(api:ReturnType<typeof fakeApi>){return renderWithProviders(<DataProvider repositories={{...createMockRepositories(),personalGap:createApiPersonalGapServices(api.client)}}><FinanceLedger/></DataProvider>);}
async function choose(label:string,option:string){await userEvent.click(screen.getByRole("combobox",{name:label}));await userEvent.click(await screen.findByRole("option",{name:option}));}
describe("U19 exact ledger workflows",()=>{
 it("converts Persian Toman strings beyond float precision and never converts another currency implicitly",()=>{
  expect(exactFinanceAmount("۹۰۰۷۱۹۹۲۵۴۷۴۰۹۹.۳","IRR",true)).toBe("9007199254740993");expect(exactFinanceAmount("12.34","USD",true)).toBe("12.34");expect(exactFinanceAmount("0","USD",false,true)).toBe("0");expect(()=>exactFinanceAmount("1e5","IRR",true)).toThrow();expect(()=>exactFinanceAmount("1.234567","USD",false)).toThrow();
 });
 it("records a genuine internal transfer using exact same-currency amounts",async()=>{
  const tx={id:"transfer",type:"TRANSFER",localDate:"2026-10-13",note:null,state:"POSTED",postings:[],sourceCaptureId:null};const api=fakeApi(c=>c.path==="/finance/accounts"?json({items:accounts,nextCursor:null}):c.path==="/finance/transfers"?json(tx):c.path==="/finance/transactions/transfer"?json(tx):json(empty));mount(api);
  await userEvent.click(screen.getByRole("button",{name:"Record an internal transfer"}));await choose("Source account","Source · IRR");await choose("Destination account","Destination · IRR");await userEvent.type(screen.getByRole("textbox",{name:"Amount (Toman)"}),"۹۰۰۷۱۹۹۲۵۴۷۴۰۹۹.۳");await userEvent.click(screen.getByRole("button",{name:"Save"}));await waitFor(()=>expect(api.writes()).toEqual(["POST /finance/transfers"]));expect(api.calls.find(c=>c.path==="/finance/transfers")?.body).toMatchObject({type:"TRANSFER",sourceAccountId:"a",destinationAccountId:"b",sourceAmount:"9007199254740993",destinationAmount:"9007199254740993",localDate:"2026-10-13",occurredAt:"2026-10-12T20:30:00.000Z",timezone:"Asia/Tehran"});expect(api.calls.find(c=>c.path==="/finance/transfers")?.body).not.toHaveProperty("rate");
 });
 it("preserves source text after a stale atomic Capture conversion and waits for another confirmation",async()=>{
  let revision=5;const capture={id:"capture",text:"Original receipt and full context",state:"INBOX"};const api=fakeApi(c=>{if(c.path==="/finance/accounts")return json({items:[accounts[0]],nextCursor:null});if(c.path==="/capture")return json({items:[{...capture,revision}],nextCursor:null});if(c.path==="/capture/capture")return json({...capture,revision});if(c.path==="/finance/transactions/from-capture"){revision=6;return err(409);}return json(empty);});mount(api);await userEvent.click(screen.getByRole("button",{name:"Record expense from Capture"}));await choose("Source account","Source · IRR");await choose("Capture",capture.text);await userEvent.type(screen.getByRole("textbox",{name:"Amount (Toman)"}),"123.4");await userEvent.click(screen.getByRole("button",{name:"Save"}));await screen.findByText("This record changed elsewhere");expect(screen.getByRole("textbox",{name:"Markdown content"})).toHaveValue(capture.text);expect(api.writes()).toEqual(["POST /finance/transactions/from-capture"]);expect(api.calls.find(c=>c.method==="POST")?.body).toMatchObject({captureId:"capture",captureRevision:5,expense:{type:"EXPENSE",accountId:"a",amount:"1234",localDate:"2026-10-13",occurredAt:"2026-10-12T20:30:00.000Z",note:capture.text}});await userEvent.click(screen.getByRole("button",{name:"Retry"}));await waitFor(()=>expect(api.calls.filter(c=>c.path==="/capture/capture")).toHaveLength(2));expect(api.writes()).toHaveLength(1);
 });
});

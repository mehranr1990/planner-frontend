import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { fakeApi, json, err } from "@/data/api/test-support";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { NotesScreen } from "./notes-screen";
import { SafeMarkdown } from "@/features/personal-runtime/runtime-ui";

function fixture() {
  let note = { id: "note-1", revisionId: "revision-1", previousRevisionId: null, spaceId: "personal", createdByUserId: "owner", revision: 1, current: true, createdAt: "2026-12-05T00:00:00Z", recordedAt: "2026-12-05T00:00:00Z", title: "First note", content: { format: "MARKDOWN", version: 1, content: "Original content" }, folderId: null, taskId: null, goalId: null, state: "ACTIVE" };
  const api = fakeApi(call => {
    if (call.path === "/notes/folders") return json({ items: [], nextCursor: null });
    if (call.path === "/notes" && call.method === "GET") return json({ items: [note], nextCursor: null });
    if (call.path === "/notes/note-1" && call.method === "GET") return json(note);
    if (call.path === "/notes/note-1" && call.method === "PATCH") {
      if (call.ifMatch !== `"${note.revision}"`) return err(409);
      note = { ...note, ...call.body, revision: note.revision + 1 };
      return json(note);
    }
    if(call.path==="/notes/note-1"&&call.method==="DELETE") {if(call.ifMatch!==`"${note.revision}"`)return err(409);note={...note,state:"ARCHIVED",revision:note.revision+1};return json(note);}
    return err(404);
  });
  return { api, get note() { return note; }, externalEdit() { note = { ...note, revision: note.revision + 1, content: { ...note.content, content: "Other writer's text" } }; }, render(id?: string) {
    const repositories = { ...createMockRepositories(), personalGap: createApiPersonalGapServices(api.client) };
    return renderWithProviders(<DataProvider repositories={repositories}><NotesScreen noteId={id} /></DataProvider>);
  } };
}

describe("U01 Notes · actual adapter and rendered editor", () => {
  it("keeps a dirty draft when navigation is declined and gives mobile editing the primary space",async()=>{
    const confirm=vi.spyOn(window,"confirm").mockReturnValue(false);const f=fixture();f.render("note-1");
    const text=await screen.findByRole("textbox",{name:"Markdown content"});await userEvent.type(text," unsaved");
    const link=screen.getByRole("link",{name:"Back"});const event=new MouseEvent("click",{bubbles:true,cancelable:true});link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);expect(confirm).toHaveBeenCalled();expect(text).toHaveValue("Original content unsaved");
    expect(screen.getByRole("heading",{name:"Folders"}).closest('[data-slot="product-card"]')).toHaveClass("hidden","lg:flex");confirm.mockRestore();
  });
  it("archives through the declared remove operation and retains the content on fresh readback",async()=>{
    const confirm=vi.spyOn(window,"confirm").mockReturnValue(true);const f=fixture();const view=f.render("note-1");
    await userEvent.click(await screen.findByRole("button",{name:"Archive"}));await waitFor(()=>expect(f.note.state).toBe("ARCHIVED"));expect(f.api.writes()).toEqual(["DELETE /notes/note-1"]);expect(f.api.calls.find(c=>c.method==="DELETE")?.ifMatch).toBe('"1"');view.unmount();f.render("note-1");expect(await screen.findByRole("textbox",{name:"Markdown content"})).toHaveValue("Original content");expect(screen.getByRole("textbox",{name:"Markdown content"})).toHaveAttribute("readonly");confirm.mockRestore();
  });
  it("opens a real note, autosaves a revision and reads it through a fresh provider", async () => {
    const f = fixture();
    const list = f.render();
    expect(await screen.findByRole("link", { name: "First note" })).toHaveAttribute("href", "/personal/notes/note-1");
    list.unmount();
    const editor = f.render("note-1");
    const text = await screen.findByRole("textbox", { name: "Markdown content" });
    await userEvent.clear(text); await userEvent.type(text, "Saved **Markdown**");
    await waitFor(() => expect(f.note.content.content).toBe("Saved **Markdown**"));
    await screen.findByText("Saved", { selector: "p[role=status]" });
    editor.unmount(); f.render("note-1");
    expect(await screen.findByRole("textbox", { name: "Markdown content" })).toHaveValue("Saved **Markdown**");
    const patch = f.api.calls.find(c => c.method === "PATCH");
    expect(patch?.ifMatch).toBe('"1"');
  });

  it("preserves a conflicting draft and does not auto-submit after reading the current revision", async () => {
    const f = fixture(); f.render("note-1");
    const text = await screen.findByRole("textbox", { name: "Markdown content" });
    f.externalEdit(); await userEvent.clear(text); await userEvent.type(text, "My unsaved draft");
    await screen.findByText("This record changed elsewhere");
    expect(text).toHaveValue("My unsaved draft");
    await userEvent.click(screen.getByRole("button", { name: "Read current version; keep my draft" }));
    await screen.findByText("Other writer's text");
    const before = f.api.calls.filter(c => c.method === "PATCH").length;
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(f.api.calls.filter(c => c.method === "PATCH")).toHaveLength(before);
    expect(text).toHaveValue("My unsaved draft");
    await userEvent.click(within(text.closest('[data-slot="product-card"]') as HTMLElement).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(f.note.content.content).toBe("My unsaved draft"));
  });

  it("renders Markdown without executable HTML or javascript URLs", () => {
    const { container } = renderWithProviders(<SafeMarkdown text={'<script>alert(1)</script>\n[bad](javascript:alert(1))\n[good](https://example.test)\n**bold**'} />);
    expect(container.querySelector('[dir="auto"] script')).toBeNull();
    expect(screen.getByText("<script>alert(1)</script>")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "good" })).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(screen.getByText("bold").tagName).toBe("STRONG");
  });
});

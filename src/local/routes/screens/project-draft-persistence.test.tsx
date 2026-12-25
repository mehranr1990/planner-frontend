import "fake-indexeddb/auto";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectDraft } from "@/features/projects/draft-persistence";
import { ProjectGate } from "@/features/projects/project-gate";
import { SettingsScreen } from "@/features/projects/settings/settings-screen";
import { ProjectTaskAdd } from "@/features/projects/tasks/project-task-add";
import { NewProjectSheet } from "@/features/projects/sheets/new-project-sheet";
import { openLocalDb, type LocalDb } from "@/local/db";
import { renderWithProviders } from "@/test/render";
import { setMockPathname, setMockSearch } from "@/test/setup";

const mocks = vi.hoisted(() => ({ local: true, db: null as unknown, tab: "tab-a", live: new Set<string>(["tab-a"]) }));
vi.mock("@/api/local-tree", () => ({ isLocalTree: () => mocks.local, markLocalTree: () => undefined }));
vi.mock("../tab-drafts", async (orig) => ({
  ...(await orig<typeof import("../tab-drafts")>()),
  claimTabId: async () => mocks.tab,
  liveTabIds: async () => mocks.live,
}));
vi.mock("../../boot/adapters", async (orig) => ({
  ...(await orig<typeof import("../../boot/adapters")>()),
  useLocalProfile: () => ({ db: mocks.db }),
}));

import { LocalProjectDraftProvider } from "./project-draft-persistence";

let n = 0;
let db: LocalDb;
beforeEach(async () => {
  db = await openLocalDb(`acct-project-drafts-${++n}`);
  mocks.db = db;
  mocks.local = true;
  mocks.tab = "tab-a";
  mocks.live = new Set(["tab-a"]);
});
afterEach(() => {
  cleanup();
});

const rows = async () => (await db.drafts.toArray()).filter((r) => r.key.startsWith("route:project-draft:"));
const withProvider = (ui: React.ReactElement) => <LocalProjectDraftProvider>{ui}</LocalProjectDraftProvider>;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Probe({ slot = "probe/p1", base }: { slot?: string; base?: string }) {
  const [text, setText] = useState("");
  const [stale, setStale] = useState(false);
  const draft = useProjectDraft(slot, { value: text, empty: !text.trim(), ...(base ? { base } : {}), onRestore: setText, onStale: () => setStale(true) });
  return (
    <div>
      <input aria-label="probe" value={text} onChange={(e) => setText(e.target.value)} />
      <button
        onClick={() => {
          setText("");
          draft.clear();
        }}
      >
        done
      </button>
      {stale ? <p>stale</p> : null}
    </div>
  );
}

describe("project form drafts (local tree)", () => {
  it("type -> remount (reload) -> restored; whitespace-only is never stored", async () => {
    const user = userEvent.setup();
    const first = renderWithProviders(withProvider(<Probe />));
    await user.type(screen.getByLabelText("probe"), "   ");
    await pause(450);
    expect(await rows()).toHaveLength(0);
    await user.type(screen.getByLabelText("probe"), "hello");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect((await rows())[0]!.key).toBe("route:project-draft:probe/p1:tab-a");
    first.unmount();
    renderWithProviders(withProvider(<Probe />));
    await waitFor(() => expect(screen.getByLabelText("probe")).toHaveValue("   hello"));
  });

  it("flushes on unmount inside the debounce window", async () => {
    const user = userEvent.setup();
    const first = renderWithProviders(withProvider(<Probe />));
    await user.type(screen.getByLabelText("probe"), "quick");
    first.unmount();
    await waitFor(async () => expect(await rows()).toHaveLength(1));
  });

  it("clear (save/cancel/discard) removes the stored draft; emptying the form drops it", async () => {
    const user = userEvent.setup();
    renderWithProviders(withProvider(<Probe />));
    await user.type(screen.getByLabelText("probe"), "x");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    await user.click(screen.getByText("done"));
    await waitFor(async () => expect(await rows()).toHaveLength(0));
    await user.type(screen.getByLabelText("probe"), "y");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    await user.clear(screen.getByLabelText("probe"));
    await waitFor(async () => expect(await rows()).toHaveLength(0));
  });

  it("two tabs keep independent drafts; a closed tab draft is adopted, a live tab draft never", async () => {
    const user = userEvent.setup();
    const a = renderWithProviders(withProvider(<Probe />));
    await user.type(screen.getByLabelText("probe"), "from A");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    a.unmount();
    mocks.live = new Set(["tab-a", "tab-b"]);
    mocks.tab = "tab-b";
    const b = renderWithProviders(withProvider(<Probe />));
    await pause(50);
    expect(screen.getByLabelText("probe")).toHaveValue(""); // tab-a is alive: not adopted
    await user.type(screen.getByLabelText("probe"), "from B");
    await waitFor(async () =>
      expect((await rows()).map((r) => r.key).sort()).toEqual(["route:project-draft:probe/p1:tab-a", "route:project-draft:probe/p1:tab-b"]),
    );
    b.unmount();
    mocks.live = new Set(["tab-c"]);
    mocks.tab = "tab-c";
    renderWithProviders(withProvider(<Probe />));
    expect(await screen.findByDisplayValue("from B")).toBeInTheDocument(); // newest orphan
  });

  it("a draft whose base changed is dropped and reported, not restored", async () => {
    const user = userEvent.setup();
    const a = renderWithProviders(withProvider(<Probe base="v1" />));
    await user.type(screen.getByLabelText("probe"), "old edit");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    a.unmount();
    renderWithProviders(withProvider(<Probe base="v2" />));
    expect(await screen.findByText("stale")).toBeInTheDocument();
    expect(screen.getByLabelText("probe")).toHaveValue("");
    await waitFor(async () => expect(await rows()).toHaveLength(0));
  });

  it("online (isLocalTree false) writes nothing and restores nothing", async () => {
    mocks.local = false;
    const user = userEvent.setup();
    await db.drafts.put({ key: "route:project-draft:probe/p1:tab-a", value: { value: "stored" }, updatedAt: 1 });
    const a = renderWithProviders(withProvider(<Probe />));
    await user.type(screen.getByLabelText("probe"), "typed");
    await pause(450);
    expect(screen.getByLabelText("probe")).toHaveValue("typed");
    a.unmount();
    expect((await rows()).map((r) => r.value)).toEqual([{ value: "stored" }]);
  });

  it("task add row: per project/phase draft, restored after remount, cleared on Enter", async () => {
    const user = userEvent.setup();
    const phase = { id: "ph1", name: "Build", start: null, end: null, progress: null, done: false, behindDays: null };
    const row = (projectId: string) =>
      withProvider(<ProjectTaskAdd projectId={projectId} phase={phase} members={[]} busy={false} onCreate={() => undefined} />);
    const first = renderWithProviders(row("p1"));
    await user.type(screen.getByRole("textbox"), "Fix login");
    await waitFor(async () => expect((await rows()).map((r) => r.key)).toEqual(["route:project-draft:task-add/p1/ph1:tab-a"]));
    first.unmount();
    const second = renderWithProviders(row("p2"));
    await pause(50);
    expect(screen.getByRole("textbox")).toHaveValue(""); // another project: independent
    second.unmount();
    renderWithProviders(row("p1"));
    expect(await screen.findByDisplayValue("Fix login")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox"), "{Enter}");
    await waitFor(async () => expect(await rows()).toHaveLength(0));
  });

  it("New project sheet: typed fields restored after remount, Cancel clears", async () => {
    const user = userEvent.setup();
    setMockPathname("/projects");
    setMockSearch("");
    const sheet = () => withProvider(<NewProjectSheet onDone={() => undefined} />);
    const first = renderWithProviders(sheet());
    await user.type(screen.getByRole("textbox", { name: "Project name" }), "Apollo");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    first.unmount();
    renderWithProviders(sheet());
    expect(await screen.findByDisplayValue("Apollo")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(async () => expect(await rows()).toHaveLength(0));
  });

  it("Settings General: edit restored after remount; a draft over changed saved data is dropped with a notice", async () => {
    const user = userEvent.setup();
    setMockPathname("/projects/website-redesign/settings");
    setMockSearch("");
    const screenEl = () =>
      withProvider(
        <ProjectGate>
          <SettingsScreen />
        </ProjectGate>,
      );
    const first = renderWithProviders(screenEl());
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.type(name, " 2026");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    first.unmount();
    const second = renderWithProviders(screenEl());
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toMatch(/ 2026$/));
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeInTheDocument();
    second.unmount();
    // The saved project changed since the draft was taken: tamper with the stored base.
    const [row] = await rows();
    await db.drafts.put({ ...row!, value: { ...(row!.value as object), base: "other" } });
    renderWithProviders(screenEl());
    expect(await screen.findByText(/draft was discarded/)).toBeInTheDocument();
    await waitFor(async () => expect(await rows()).toHaveLength(0));
  });
});

import "fake-indexeddb/auto";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectBanner, ProjectContextProvider, ProjectsLocalModeContext, HeldProjectBannerContext } from "@/features/projects/project-gate";
import type { ProjectCapabilities, ProjectSummary } from "@/data/project-domain";
import { renderWithProviders } from "@/test/render";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createProjectCoreServices, createProjectCoreSlots } from "../../repos/projects/core";
import { localCapabilities } from "../../repos/projects/core/summary";
import { makeRepoContext } from "../../repos/shared/context";
import { HeldProjectBanner } from "./held-project-banner";

// The profile database comes from the (mocked) local profile hook; the rest is the REAL ProjectBanner + banner.
const profile = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../../repos/provider", () => ({ useLocalProfile: () => ({ db: profile.db, status: "ready" }) }));

let db: LocalDb;
let counter = 0;
const ctx = () => makeRepoContext({ today: () => "2026-10-13", now: () => "2026-10-13T14:35:00+03:30", clock: () => 7_000, newId: () => crypto.randomUUID() });
const held = (op: unknown) => (op as { heldProjectId?: string }).heldProjectId;

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-held-ui-${counter}`);
  profile.db = db;
  const slots = createProjectCoreSlots(db, ctx());
  await slots.projectCreate.create({ name: "Website Redesign", key: "WEB", startDate: "2026-09-01", endDate: "2026-12-20", template: "kanban", attemptId: "p1" });
  await db.table("projectTasks").put({ id: "t1", projectId: "p1", statusId: "todo", due: null, assignees: [], rev: 1, title: "Draft" });
  await db.outbox.add({ opId: "task-op", entityType: "projectTask", entityId: "t1", op: "update", baseRev: 1, payload: { id: "t1", projectId: "p1" }, status: "pending", createdAt: 1, attempts: 0 });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => vi.restoreAllMocks());

async function renderBanner() {
  const row = await db.table("projects").get("p1");
  const access = await createProjectCoreSlots(db, ctx()).projects.access("p1");
  if (access.status !== "ok") throw new Error("expected ok");
  const value = { project: access.project as ProjectSummary, capabilities: access.capabilities as ProjectCapabilities, demo: null, refetch: () => {} };
  expect(access.capabilities).toEqual(localCapabilities(row));
  return renderWithProviders(
    <ProjectsLocalModeContext.Provider value>
      <HeldProjectBannerContext.Provider value={HeldProjectBanner}>
        <ProjectContextProvider value={value}>
          <ProjectBanner />
        </ProjectContextProvider>
      </HeldProjectBannerContext.Provider>
    </ProjectsLocalModeContext.Provider>,
  );
}

it("a normal Project shows no held banner", async () => {
  await renderBanner();
  expect(document.querySelector("[data-banner]")).toBeNull();
});

it("a held Project shows the held banner (not the generic read-only one) with export, keep and the later-discard note", async () => {
  await createProjectCoreServices(db, ctx()).markCollaborative("p1");
  await renderBanner();
  const banner = await screen.findByRole("status");
  expect(banner).toHaveAttribute("data-banner", "held");
  expect(banner).toHaveTextContent(/became shared/i);
  expect(banner).toHaveTextContent(/nothing was deleted and nothing was sent/i);
  await waitFor(() => expect(banner).toHaveTextContent(/3 unsent edits/));
  expect(screen.getByRole("button", { name: "Export my local work" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Keep as read-only local copy" })).toBeEnabled();
  expect(screen.getByTestId("held-discard-later")).toHaveTextContent(/later update/i);
  expect(screen.queryByRole("button", { name: /discard/i })).toBeNull();
});

it("export downloads the JSON (offline) and leaves the ops pending and held", async () => {
  await createProjectCoreServices(db, ctx()).markCollaborative("p1");
  const blobs: Blob[] = [];
  const created = vi.fn((blob: Blob) => (blobs.push(blob), "blob:held"));
  URL.createObjectURL = created as never;
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const before = await listOutbox(db);
  await renderBanner();
  await userEvent.click(await screen.findByRole("button", { name: "Export my local work" }));
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  const parsed = JSON.parse(await blobs[0]!.text());
  expect(parsed.project.id).toBe("p1");
  expect(parsed.tables.projectTasks.map((row: { id: string }) => row.id)).toEqual(["t1"]);
  expect(parsed.unsentOps.map((op: { opId: string }) => op.opId)).toContain("task-op");
  expect(await screen.findByText(/Exported/)).toBeInTheDocument();
  const after = await listOutbox(db);
  expect(after.map((op) => [op.opId, op.status])).toEqual(before.map((op) => [op.opId, op.status]));
  expect(after.filter((op) => op.entityId === "t1").every((op) => held(op) === "p1")).toBe(true);
});

it("keep as read-only copy records the choice, disables itself and changes nothing else", async () => {
  await createProjectCoreServices(db, ctx()).markCollaborative("p1");
  const before = await listOutbox(db);
  await renderBanner();
  await userEvent.click(await screen.findByRole("button", { name: "Keep as read-only local copy" }));
  expect(await screen.findByText(/Kept as a read-only local copy/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Keep as read-only local copy" })).toBeDisabled();
  expect(screen.getByRole("status")).toHaveAttribute("data-banner", "held"); // never dismissible
  expect(await listOutbox(db)).toEqual(before);
});

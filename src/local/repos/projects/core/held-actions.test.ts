import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../../db";
import { makeRepoContext } from "../../shared/context";
import { assertProjectWritable } from "../shared";
import { buildHeldExportFile, HELD_DISCARD_AVAILABLE, keepHeldAsReadOnlyCopy, readHeldState } from "./held-actions";
import { createProjectCoreServices, createProjectCoreSlots } from "./index";
import { localCapabilities } from "./summary";

// The held state is exercised with a FIXTURE (markCollaborative); real remote detection is P18 (observeRemoteMembership).
let counter = 0;
let ids = 0;
const nowMs = 5_000;
let db: LocalDb;
let profile: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const ctx = () => makeRepoContext({ today: () => "2026-10-13", now: () => "2026-10-13T14:35:00+03:30", clock: () => nowMs, newId: () => `id-${(ids += 1)}` });
const held = (op: unknown) => (op as { heldProjectId?: string }).heldProjectId;

async function seed() {
  const slots = createProjectCoreSlots(db, ctx());
  await slots.projectCreate.create({ name: "Website Redesign", key: "WEB", startDate: "2026-09-01", endDate: "2026-12-20", template: "kanban", attemptId: "p1" });
  await db.table("projectTasks").bulkPut([
    { id: "t1", projectId: "p1", statusId: "todo", due: null, assignees: [], rev: 1, title: "Draft the homepage" },
    { id: "t2", projectId: "p1", statusId: "done", due: null, assignees: [], rev: 1, title: "Pick colours" },
  ]);
  await db.outbox.bulkAdd([
    { opId: "task-op-1", entityType: "projectTask", entityId: "t1", op: "update", baseRev: 1, payload: { id: "t1", projectId: "p1", statusId: "todo" }, status: "pending", createdAt: 1, attempts: 0 },
    // A secret-looking field must never reach the export file.
    { opId: "task-op-2", entityType: "projectTask", entityId: "t2", op: "update", baseRev: 1, payload: { id: "t2", projectId: "p1", accessToken: "SECRET-VALUE" }, status: "failed", createdAt: 2, attempts: 3 },
  ]);
  return slots;
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  profile = `acct-held-${counter}`;
  db = await openLocalDb(profile);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

describe("held Project: keep and export, no network", () => {
  it("an ordinary Project reads as not held", async () => {
    await seed();
    expect(await readHeldState(db, "p1")).toEqual({ held: false, since: null, unsentOps: 0, choice: null });
  });

  it("reports the hold, keeps every pending op pending with heldProjectId, and discards nothing", async () => {
    await seed();
    const before = await listOutbox(db);
    await createProjectCoreServices(db, ctx()).markCollaborative("p1");
    const after = await listOutbox(db);
    expect(after.map((op) => op.opId)).toEqual(before.map((op) => op.opId));
    expect(after.map((op) => op.status)).toEqual(before.map((op) => op.status));
    const p1 = after.filter((op) => op.entityId === "p1" || op.entityId === "t1" || op.entityId === "t2");
    expect(p1.length).toBeGreaterThanOrEqual(3);
    expect(p1.every((op) => held(op) === "p1")).toBe(true);
    const state = await readHeldState(db, "p1");
    expect(state).toMatchObject({ held: true, since: nowMs, unsentOps: after.filter((op) => held(op) === "p1").length, choice: null });
    expect(state.unsentOps).toBe((await db.table("projectHolds").get("p1")).opIds.length);
    expect(await db.table("projectTasks").count()).toBe(2);
  });

  it("exports the Project rows and the unsent ops as JSON, with no secrets, and does not change anything", async () => {
    await seed();
    await createProjectCoreServices(db, ctx()).markCollaborative("p1");
    const snapshotBefore = { outbox: await listOutbox(db), projects: await db.table("projects").toArray() };
    const file = await buildHeldExportFile(db, ctx(), "p1");
    expect(file.filename).toBe("planexa-project-WEB-local-work.json");
    const parsed = JSON.parse(file.json);
    expect(parsed).toMatchObject({ schema: "planexa-project-export/1", project: { id: "p1", name: "Website Redesign", held: { reason: "became-collaborative" } }, hold: { projectId: "p1" } });
    expect(parsed.tables.projectTasks.map((row: { id: string }) => row.id).sort()).toEqual(["t1", "t2"]);
    expect(parsed.tables.projectTasks[0].title).toBeDefined();
    expect(parsed.unsentOps.map((op: { opId: string }) => op.opId)).toEqual(expect.arrayContaining(["task-op-1", "task-op-2"]));
    expect(file.json).not.toContain("SECRET-VALUE");
    expect(parsed.unsentOps.find((op: { opId: string }) => op.opId === "task-op-2").payload.accessToken).toBe("[redacted]");
    expect(await listOutbox(db)).toEqual(snapshotBefore.outbox);
    expect(await db.table("projects").toArray()).toEqual(snapshotBefore.projects);
  });

  it("keep as read-only local copy records the choice only: hold, ops and rows are untouched", async () => {
    await seed();
    await createProjectCoreServices(db, ctx()).markCollaborative("p1");
    const before = { outbox: await listOutbox(db), project: await db.table("projects").get("p1"), hold: await db.table("projectHolds").get("p1") };
    await keepHeldAsReadOnlyCopy(db, ctx(), "p1");
    await keepHeldAsReadOnlyCopy(db, ctx(), "p1");
    expect((await readHeldState(db, "p1")).choice).toEqual({ choice: "keep-read-only", at: nowMs });
    expect(await listOutbox(db)).toEqual(before.outbox);
    expect(await db.table("projects").get("p1")).toEqual(before.project);
    expect(await db.table("projectHolds").get("p1")).toEqual(before.hold);
  });

  it("keep is a no-op for a Project that is not held (no choice row invented)", async () => {
    await seed();
    await keepHeldAsReadOnlyCopy(db, ctx(), "p1");
    expect(await db.meta.get("projectHeldChoice:p1")).toBeUndefined();
  });

  it("discard is not built: there is no way to drop unsent edits from here", () => {
    expect(HELD_DISCARD_AVAILABLE).toBe(false);
  });

  it("refuses every write path of a held Project and reports editable=false", async () => {
    const slots = await seed();
    await createProjectCoreServices(db, ctx()).markCollaborative("p1");
    const code = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return "no-error";
    };
    expect(await code(slots.projects.setManualStatus("p1", "completed"))).toBe("forbidden");
    expect(await code(slots.settings.update("p1", { name: "x" }))).toBe("forbidden");
    expect(await code(slots.settings.remove("p1", { name: "Website Redesign", password: "" }))).toBe("forbidden");
    expect(await code(slots.workflowDrafts.discardDraft("p1"))).toBe("forbidden");
    expect(await code(slots.settings.archive("p1"))).toBe("forbidden");
    expect(await code(slots.fields.save("p1", [{ name: "F", type: "text", appliesTo: ["tasks"], required: false }]))).toBe("forbidden");
    await expect(assertProjectWritable(db, "p1")).rejects.toMatchObject({ reason: "held" });
    const access = await slots.projects.access("p1");
    expect(access.status === "ok" && access.capabilities).toMatchObject({ editGeneral: false, createTask: false, editTasks: false, uploadFile: false, ownProject: false, export: true });
    const row = await db.table("projects").get("p1");
    expect(localCapabilities(row)).toMatchObject({ editGeneral: false, createTask: false, comment: false, archiveProject: false });
    expect(await db.table("projects").get("p1")).toEqual(row);
  });

  it("keeps the hold, the ops and the choice after the database is closed and reopened", async () => {
    await seed();
    await createProjectCoreServices(db, ctx()).markCollaborative("p1");
    await keepHeldAsReadOnlyCopy(db, ctx(), "p1");
    const unsent = (await readHeldState(db, "p1")).unsentOps;
    db.close();
    db = await openLocalDb(profile);
    const state = await readHeldState(db, "p1");
    expect(state).toMatchObject({ held: true, unsentOps: unsent, choice: { choice: "keep-read-only" } });
    expect((await db.table("projects").get("p1")).held).toBeDefined();
    await expect(assertProjectWritable(db, "p1")).rejects.toMatchObject({ reason: "held" });
    expect((await listOutbox(db)).filter((op) => held(op) === "p1")).toHaveLength(unsent);
  });
});

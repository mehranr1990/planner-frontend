import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { openLocalDb, type LocalDb } from "../db";
import { createVoiceStore } from "../files";
import { wavBlob } from "../files/voice/wav";
import { createLocalRepositories } from "../repos/create";
import { createLocalGoalManagement } from "../repos/capture/goals-manage";
import { captureWithVoice } from "../repos/capture/voice-link";
import { createFocusPlanPart } from "../repos/focus";
import { makeRepoContext } from "../repos/shared/context";
import { assertAdapterContract } from "./adapter-contract";
import { brainDumpAdapter, textCaptureAdapter, voiceCaptureAdapter } from "./adapters/capture";
import { timeEntryAdapter } from "./adapters/focus";
import { goalAdapter, goalReviewAdapter } from "./adapters/goals";
import { createAdapterCtx } from "./ctx";

let counter = 0;
let db: LocalDb;
beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`capture-adapters-${counter}`);
});

const at = "2026-10-13T08:00:00.000Z";
type Fields = Record<string, unknown>;

describe("capture, goal and focus adapter contracts", () => {
  it("CAPTURE and BRAIN_DUMP", async () => {
    const repos = createLocalRepositories(db);
    const day = makeRepoContext().today();
    const snoozed = await repos.inbox.capture({ text: "later", source: "share" });
    await repos.inbox.snooze([snoozed.id], new Date(Date.now() + 86_400_000).toISOString());
    await repos.inbox.capture({ text: "now" });
    const line = await repos.brainDump.add(day, "one");
    const struck = await repos.brainDump.add(day, "two");
    await repos.brainDump.sendToInbox(day, [line.id]);
    await repos.brainDump.strike(day, [struck.id], true);
    await assertAdapterContract(db, textCaptureAdapter, (fields) => ({ ...fields, createdAt: at, voiceFileId: null }));
    await assertAdapterContract(db, brainDumpAdapter, (fields) => ({ ...fields, savedAt: at }));
  });

  it("VOICE_CAPTURE, including the detach the test server cannot prove", async () => {
    const voice = await createVoiceStore(db, makeRepoContext()).save({ blob: wavBlob(new Int16Array(1600).fill(1000), 16000), durationMs: 100, sampleRate: 16000 });
    await captureWithVoice(db, makeRepoContext(), { voiceCaptureId: voice.id, text: "standup" });
    await assertAdapterContract(db, voiceCaptureAdapter, (fields) => ({ ...fields, createdAt: at }));
    expect(await textCaptureAdapter.listLocal(createAdapterCtx(db, Date.now))).toEqual([]);

    const server = { text: "standup", origin: "voice", state: "INBOX" as const, snoozedUntil: null, voiceFileId: "file" };
    const command = (desired: Fields, held: Fields | null) =>
      voiceCaptureAdapter.command(createAdapterCtx(db, Date.now), { localId: "x", id: "x", desired: desired as never, server: held as never, serverData: null, rev: 1, serverDeleted: false });
    expect(await command(server, null)).toMatchObject({ operation: "VOICE_CAPTURE_CREATE", body: { voiceFileId: "file", text: "standup" } });
    expect(await command({ ...server, voiceFileId: null }, server)).toEqual({ operation: "VOICE_CAPTURE_PATCH", body: { voiceFileId: null } });
    expect(await command({ ...server, state: "ARCHIVED" }, server)).toEqual({ operation: "VOICE_CAPTURE_PATCH", body: { archive: true } });
  });

  it("GOAL and GOAL_REVIEW", async () => {
    const repos = createLocalRepositories(db);
    const goal = await repos.goals.create({ title: "Ship", milestones: [{ title: "alpha", dueDay: null }], measure: { current: 1, target: 4, unit: "n" } });
    const task = await repos.tasks.create({ title: "t", goalId: goal.id });
    const manage = createLocalGoalManagement(db, makeRepoContext()).goals;
    const header = async () => ({ "If-Match": `"${(await db.table("captureGoals").get(goal.id)).rev}"` });
    await manage.createByIdReviews({ path: { id: goal.id }, header: await header(), body: { reflection: "fine" } } as never);
    const serverGoal = (fields: Fields) => ({
      ...fields,
      progressMode: fields.mode,
      manualProgress: fields.manualProgress ?? "0",
      milestones: (fields.milestones as (Fields & { done: boolean })[]).map((m) => ({ ...m, status: m.done ? "COMPLETED" : "OPEN" })),
      taskLinks: (fields.taskLinks as Fields[]).map((l, i) => ({ ...l, id: `link-${i}` })),
      habitLinks: [],
    });
    await assertAdapterContract(db, goalAdapter, serverGoal);
    expect((await db.table("tasks").get(task.id)).goalId).toBe(goal.id);
    await assertAdapterContract(db, goalReviewAdapter, (fields) => ({ ...fields, kind: "REVIEW", createdAt: at }));
  });

  it("TIME_ENTRY", async () => {
    const repos = createLocalRepositories(db);
    const task = await repos.tasks.create({ title: "deep" });
    const ctx = makeRepoContext();
    await createFocusPlanPart(db, ctx).recordFocusSessions(ctx.today(), { count: 1, cycle: 1, spans: [{ endAt: Date.now() - 1000, ms: 60_000, taskId: task.id }] } as never);
    await assertAdapterContract(db, timeEntryAdapter, (fields) => ({ ...fields, state: "RECORDED" }));
  });
});

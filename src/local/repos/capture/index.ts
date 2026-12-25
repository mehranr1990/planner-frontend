import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import type { TaskCouplingPart } from "../shared/coupling";
import { createLocalBrainDumpRepository } from "./brain-dump-repo";
import { createGoalsCouplingPart, createLocalGoalsRepository } from "./goals-repo";
import { createLocalInboxRepository } from "./inbox-repo";

/** P14 lane C (goals, inbox/capture, brain dump, triage/conversion). */
export const CAPTURE_SLOTS = ["inbox", "brainDump", "goals"] as const;
export type CaptureSlots = Pick<Repositories, (typeof CAPTURE_SLOTS)[number]>;

export function createCaptureSlots(db: LocalDb, ctx: LocalRepoContext): CaptureSlots {
  return {
    inbox: createLocalInboxRepository(db, ctx),
    brainDump: createLocalBrainDumpRepository(db, ctx),
    goals: createLocalGoalsRepository(db, ctx),
  };
}

/** Goal links for the Tasks repository (resolveGoal; a goal rename copies goalTitle in the goals repository itself). */
export function createGoalsCoupling(_ctx: LocalRepoContext): TaskCouplingPart | undefined {
  return createGoalsCouplingPart();
}

export { convertBrainDumpLineToTask } from "./brain-dump-repo";
export { convertInboxToJournal } from "./inbox-repo";

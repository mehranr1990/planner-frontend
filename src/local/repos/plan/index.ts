import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import type { TaskCouplingPart } from "../shared/coupling";
import { createLocalBlocksRepository } from "./blocks-repo";
import { createBlocksCoupling as createCoupling } from "./coupling";
import { createLocalPlanRepository } from "./plan-repo";
import { createLocalWorkingHoursRepository } from "./working-hours-repo";

/** P14 lane B (plan / blocks / calendar / availability). Owner: lane B; registration: coordinator. */
export const PLAN_SLOTS = ["blocks", "plan", "workingHours"] as const;
export type PlanSlots = Pick<Repositories, (typeof PLAN_SLOTS)[number]>;

/** focusToday / recordFocusSessions are the Focus lane's (P15); lane B delegates them and owns priorities. */
export type FocusPlanPart = Pick<Repositories["plan"], "focusToday" | "recordFocusSessions" | "focusRecovery">;

export function createPlanSlots(db: LocalDb, ctx: LocalRepoContext, deps: { focus?: FocusPlanPart }): PlanSlots {
  return {
    blocks: createLocalBlocksRepository(db, ctx),
    plan: createLocalPlanRepository(db, ctx, deps),
    workingHours: createLocalWorkingHoursRepository(db, ctx),
  };
}

/** Block follow for the Tasks repository (task date/time/duration/done/delete move, resize, complete or remove its block). */
export function createBlocksCoupling(ctx: LocalRepoContext): TaskCouplingPart | undefined {
  return createCoupling(ctx);
}

export { createLocalCalendarBlocks } from "./calendar-blocks";
export type { LocalCalendarBlocks, NewCalendarBlock } from "./calendar-blocks";

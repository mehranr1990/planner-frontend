import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import type { TaskCouplingPart } from "../shared/coupling";
import { createProjectCoreSlots, PROJECT_SLOTS_CORE } from "./core";
import { createProjectDocumentMethods } from "./documents";
import { createProjectExtraSlots, createProjectTaskExtras, PROJECT_SLOTS_EXTRAS } from "./extras";
import { createLocalRecoveryRepository } from "./recovery-slot";
import { createProjectTaskCoupling, createProjectTaskSlots, createProjectWorkTaskMethods, PROJECT_SLOTS_TASKS } from "./tasks";

/*
 * P16 composition (coordinator-owned). Lanes: core (A), tasks (B), extras (C). Files (D) are composed in create.ts.
 * `base` = the other task coupling parts (blocks, goals, recurrence); the ProjectTask part goes LAST in the Personal tasks coupling.
 */
export const PROJECT_SLOTS = [...PROJECT_SLOTS_CORE, ...PROJECT_SLOTS_TASKS, ...PROJECT_SLOTS_EXTRAS, "recovery"] as const;
export type ProjectSlot = (typeof PROJECT_SLOTS)[number];

export interface ProjectComposition {
  slots: Pick<Repositories, ProjectSlot>;
  /** Coupling part for the Personal tasks repository (projection follow). */
  taskCoupling: TaskCouplingPart;
}

export function createProjectComposition(db: LocalDb, ctx: LocalRepoContext, base: TaskCouplingPart): ProjectComposition {
  const extras = createProjectTaskExtras();
  const core = createProjectCoreSlots(db, ctx);
  const tasks = createProjectTaskSlots(db, ctx, base, extras);
  const more = createProjectExtraSlots(db, ctx);
  // Task-level ProjectWork methods (lane B) override lane C's refusals; the rest of projectWork stays lane C's.
  const projectWork = { ...more.projectWork, ...createProjectWorkTaskMethods(db, ctx, extras), ...createProjectDocumentMethods(db, ctx) } as typeof more.projectWork;
  return { slots: { ...core, ...tasks, ...more, projectWork, recovery: createLocalRecoveryRepository(db, ctx) } as Pick<Repositories, ProjectSlot>, taskCoupling: createProjectTaskCoupling(db, ctx, extras) };
}

import type { Migration } from "../schema";
import { PROJECT_CORE_STORES } from "../../repos/projects/stores-core";
import { PROJECT_TASK_STORES } from "../../repos/projects/stores-tasks";

// P16 · Projects core + ProjectTask. Table definitions live in lane-owned constants; this file only composes them.
export const v11: Migration = { version: 11, stores: { ...PROJECT_CORE_STORES, ...PROJECT_TASK_STORES } };

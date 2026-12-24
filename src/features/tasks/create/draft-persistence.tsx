"use client";

import { createContext, use } from "react";
import type { TaskDraft } from "./create-draft";

/*
 * Optional seam: where the Task-create form keeps its unsaved draft. The online tree provides none (the
 * form behaves exactly as before). The local-first tree provides a durable implementation so that a
 * reload, a hard navigation or an old-tab closure never silently drops what was typed (P13 condition 2).
 * `update(draft)` mirrors the form (null = the form was emptied; the stored draft is dropped shortly after,
 * never on a leave/transition); `clear()` drops it at once (after a successful create).
 */
export interface TaskDraftPersistence {
  load(): Promise<TaskDraft | undefined>;
  update(draft: TaskDraft | null): void;
  clear(): void;
}

const DraftPersistenceContext = createContext<TaskDraftPersistence | null>(null);
export const TaskDraftPersistenceProvider = DraftPersistenceContext.Provider;
export const useTaskDraftPersistence = () => use(DraftPersistenceContext);

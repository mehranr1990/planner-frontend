import type { Migration } from "../schema";
import { PROJECT_DOCUMENT_STORES } from "../../repos/projects/stores-documents";
import { PROJECT_EXTRA_STORES } from "../../repos/projects/stores-extras";

// P16 · Project extras (milestones, risks, goals, activity, imports, calendar).
export const v12: Migration = { version: 12, stores: { ...PROJECT_EXTRA_STORES, ...PROJECT_DOCUMENT_STORES } };

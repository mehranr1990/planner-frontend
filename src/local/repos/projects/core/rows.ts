import type { Table } from "dexie";
import type {
  CustomField,
  ProjectHealth,
  ProjectManualStatus,
  ProjectPerson,
  ProjectTemplate,
  ProjectTint,
  ProjectWorkflow,
  WorkflowDraft,
} from "@/data/project-domain";
import type { LocalDb } from "../../../db";
import { LOCAL_USER_ID, type ProjectGateRow } from "../shared";
import type { ProjectMembershipFacts } from "./individual";

/*
 * Stored shapes of the lane A tables (index strings: ../stores-core.ts). `rev` / `updatedAt` are sync bookkeeping the
 * UI never sees; outbox payloads are the row minus those (see payloads.ts).
 */

/** The one local person. The UI may relabel it with the profile's display name; ids never change. */
export const LOCAL_PERSON: ProjectPerson = { id: LOCAL_USER_ID, name: "Me", initials: "ME" };

/** Days a deleted Project stays recoverable (P12 7-day recovery). */
export const PROJECT_RECOVERY_DAYS = 7;
export const PROJECT_RECOVERY_MS = PROJECT_RECOVERY_DAYS * 24 * 60 * 60 * 1000;

export interface ProjectRow extends ProjectGateRow {
  name: string;
  /** Task prefix, uppercase, rules in src/data/project-key.ts. Reserved while the row exists (also while soft-deleted). */
  key: string;
  initials: string;
  tint: ProjectTint;
  description: string;
  template: ProjectTemplate;
  startDate: string | null;
  endDate: string | null;
  health: ProjectHealth | null;
  statusNote: { text: string; at: string } | null;
  manualStatus: ProjectManualStatus | null;
  /** The single member's weekly project hours (Members > capacity); null = not set. */
  capacityHours: number | null;
  createdAt: number;
  /** ISO instant of the last archive (lifecycle line). */
  lifecycleAt?: string;
  /** Recent order for the switcher (view preference; writing it never bumps rev or emits an op). */
  openedAt?: number;
  /** Sync saw the server delete it: it can only be restored online, never from this device. */
  serverDeleted?: boolean;
  /** Last membership facts a linked profile observed from the server (P18 writes it through observeRemoteMembership). */
  remote?: ProjectMembershipFacts;
}

export interface ProjectWorkflowRow {
  /** Primary key. */
  projectId: string;
  rev: number;
  updatedAt: number;
  workflow: ProjectWorkflow;
}

export interface ProjectWorkflowDraftRow {
  projectId: string;
  rev: number;
  updatedAt: number;
  draft: WorkflowDraft;
}

export interface ProjectFieldRow {
  id: string;
  projectId: string;
  position: number;
  rev: number;
  updatedAt: number;
  /** valueCount is not stored: no custom field values exist locally, so it is always 0. */
  field: Omit<CustomField, "valueCount">;
}

export interface ProjectHoldRow {
  /** Primary key. */
  projectId: string;
  since: number;
  reason: "became-collaborative";
  /** opIds of the outbox ops that were held (pending / failed / sending when the Project was flipped). */
  opIds: string[];
}

export const projectsTable = (db: LocalDb): Table<ProjectRow, string> => db.table("projects");
export const workflowsTable = (db: LocalDb): Table<ProjectWorkflowRow, string> => db.table("projectWorkflows");
export const draftsTable = (db: LocalDb): Table<ProjectWorkflowDraftRow, string> => db.table("projectWorkflowDrafts");
export const fieldsTable = (db: LocalDb): Table<ProjectFieldRow, string> => db.table("projectFields");
export const holdsTable = (db: LocalDb): Table<ProjectHoldRow, string> => db.table("projectHolds");
export const tombstonesTable = (db: LocalDb): Table => db.table("tombstones");

/** Names that may not exist yet in a db opened before another lane registered them; reads tolerate their absence. */
export function existingTable(db: LocalDb, name: string): Table | undefined {
  return db.tables.find((table) => table.name === name);
}

/** Outbox payload of a Project (server-shaped create body + lifecycle); never the bookkeeping fields. */
export function projectPayload(row: ProjectRow) {
  return {
    id: row.id,
    key: row.key,
    title: row.name,
    description: row.description,
    startDate: row.startDate,
    endDate: row.endDate,
    template: row.template,
    tint: row.tint,
    initials: row.initials,
    lifecycle: row.status,
    manualStatus: row.manualStatus,
    health: row.health,
    statusNote: row.statusNote,
    capacityHours: row.capacityHours,
  };
}

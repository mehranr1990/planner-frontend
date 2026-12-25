import { isValidProjectKey } from "@/data/project-key";
import { PROJECT_MANUAL_STATUSES, type ProjectAccess, type ProjectDirectory, type ProjectFilter } from "@/data/project-domain";
import type { ProjectCreateRepository, ProjectRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import { writeAtomic, type LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { LocalUnavailableError } from "../../errors";
import { readProjectGate } from "../shared";
import { logProjectActivityInTx, PROJECT_ACTIVITY_TABLES } from "../extras/activity";
import { seedPhasesInTx } from "../extras/phase-seed";
import { computeProjectKpis } from "../extras/reports-repo";
import { deleteProject, restoreProject } from "./lifecycle";
import { readProjectFacts } from "./reads";
import { existingTable, PROJECT_RECOVERY_MS, projectPayload, projectsTable, workflowsTable, type ProjectRow } from "./rows";
import { seedPhases, seedWorkflow } from "./seed";
import { localCapabilities, summaryOf, toSummary } from "./summary";
import { changeProject, writeDomain } from "./write";

const NOTE_MAX = 280;
const RECENT_MAX = 3;

/** Initials tile: first letters of the first two words (any script). */
function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0] ?? "")
      .join("")
      .toLocaleUpperCase() || "P"
  );
}

/** Keys are unique among local Projects (a soft-deleted one keeps its key for the recovery window, so restore can never collide). */
export async function projectKeyTaken(db: LocalDb, ctx: LocalRepoContext, key: string, exceptId?: string): Promise<boolean> {
  const now = ctx.clock();
  // A Project deleted longer than the recovery window can never be restored, so its key is free again.
  return (await projectsTable(db).where("key").equals(key).toArray()).some(
    (row) => row.id !== exceptId && (row.deletedAt === undefined || now - row.deletedAt <= PROJECT_RECOVERY_MS),
  );
}

const live = (row: ProjectRow | undefined): row is ProjectRow => row !== undefined && row.deletedAt === undefined;

export function createLocalProjectRepository(db: LocalDb, ctx: LocalRepoContext): ProjectRepository {
  async function need(id: string): Promise<ProjectRow> {
    const row = await projectsTable(db).get(id);
    if (!live(row)) throw new RepositoryError("not-found", `No project ${id}`);
    return row;
  }

  /** "Recent" is a view preference: writing it never bumps rev nor emits an op, and a failure never fails the read. */
  async function markOpened(id: string): Promise<void> {
    const alreadyTop = (rows: ProjectRow[]) => {
      const row = rows.find((candidate) => candidate.id === id);
      return !row || (row.openedAt !== undefined && row.openedAt === Math.max(0, ...rows.map((candidate) => candidate.openedAt ?? 0)));
    };
    try {
      // Read first: a write (even a no-op one) announces a change, and every open would otherwise refresh the readers.
      if (alreadyTop((await projectsTable(db).toArray()).filter(live))) return;
      await writeAtomic(db, [projectsTable(db)], async () => {
        const rows = (await projectsTable(db).toArray()).filter(live);
        if (alreadyTop(rows)) return;
        await projectsTable(db).update(id, { openedAt: Math.max(0, ...rows.map((candidate) => candidate.openedAt ?? 0)) + 1 });
      });
    } catch {
      // best effort
    }
  }

  return {
    async listAccessible() {
      const rows = (await projectsTable(db).toArray()).filter(live);
      const facts = await readProjectFacts(db, ctx, rows.map((row) => row.id));
      const sorted = [...rows].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const activeRows = rows.filter((row) => row.status === "active");
      const counts: Record<ProjectFilter, number> = {
        all: activeRows.length,
        owned: activeRows.length,
        member: 0,
        invitations: 0,
        archived: rows.length - activeRows.length,
      };
      const directory: ProjectDirectory = {
        projects: sorted.map((row) => toSummary(row, facts.get(row.id), row.status === "archived" && !row.held)),
        counts,
        recentIds: activeRows
          .filter((row) => row.openedAt !== undefined)
          .sort((a, b) => b.openedAt! - a.openedAt!)
          .slice(0, RECENT_MAX)
          .map((row) => row.id),
      };
      return directory;
    },

    async access(id) {
      const row = await projectsTable(db).get(id);
      // Missing and deleted are the same answer (no discovery).
      if (!live(row)) return { status: "not-available" } satisfies ProjectAccess;
      await markOpened(id);
      return { status: "ok", project: await summaryOf(db, ctx, row), capabilities: localCapabilities(row) } satisfies ProjectAccess;
    },

    async setStatus(id, { health, note }) {
      const text = note.trim();
      if (text.length > NOTE_MAX) throw new RepositoryError("invalid", "Status note is at most 280 characters");
      const row = await changeProject(
        db,
        ctx,
        id,
        async (next, _emit) => {
          next.health = health;
          next.statusNote = text ? { text, at: ctx.now() } : null;
          // The activity row stays local: the Project's own update op already carries the change.
          await logProjectActivityInTx(db, ctx, id, { kind: "status", health, note: text });
        },
        { tables: PROJECT_ACTIVITY_TABLES(db) },
      );
      return summaryOf(db, ctx, row);
    },

    async setManualStatus(id, status) {
      if (!PROJECT_MANUAL_STATUSES.includes(status)) throw new RepositoryError("invalid", `Bad status "${status}"`);
      const row = await changeProject(
        db,
        ctx,
        id,
        async (next, _emit, stored) => {
          next.manualStatus = status;
          if (stored.manualStatus !== status) await logProjectActivityInTx(db, ctx, id, { kind: "manual-status", from: stored.manualStatus, to: status });
        },
        { tables: PROJECT_ACTIVITY_TABLES(db) },
      );
      return summaryOf(db, ctx, row);
    },

    async summary(id) {
      await need(id);
      return computeProjectKpis(db, ctx, id);
    },

    async restore(id) {
      return summaryOf(db, ctx, await restoreProject(db, ctx, id));
    },
  };
}

/** The server's initial template catalogue: local Projects use only what can sync (a Team-owned Project is never individual, D-11). */
const CATALOGUE = ["blank", "kanban", "scrum"] as const;

export function createLocalProjectCreateRepository(db: LocalDb, ctx: LocalRepoContext): ProjectCreateRepository {
  return {
    limits: { templates: CATALOGUE, teamOwner: false, discard: true },

    async isKeyAvailable(key) {
      return isValidProjectKey(key) && !(await projectKeyTaken(db, ctx, key));
    },

    async create(input) {
      if (input.ownerTeamId) throw new LocalUnavailableError("project-team-owner");
      if (!(CATALOGUE as readonly string[]).includes(input.template)) throw new LocalUnavailableError("project-template");
      const name = input.name.trim();
      if (!name) throw new RepositoryError("invalid", "Name is required");
      if (!isValidProjectKey(input.key)) throw new RepositoryError("invalid", "key-format");
      const startDate = input.startDate || null;
      const endDate = input.endDate || null;
      if (startDate && endDate && endDate < startDate) throw new RepositoryError("invalid", "End before start");
      const id = input.attemptId ?? ctx.newId();

      const row = await writeDomain(
        db,
        [projectsTable(db), workflowsTable(db), ...(existingTable(db, "projectPhases") ? [db.table("projectPhases")] : [])],
        async (_tx, emit) => {
          // A resubmit with the same attempt id replays the first result instead of creating a duplicate.
          const existing = await projectsTable(db).get(id);
          if (existing) {
            if (!live(existing)) throw new RepositoryError("conflict", "project-deleted");
            return existing;
          }
          if (await projectKeyTaken(db, ctx, input.key)) throw new RepositoryError("invalid", "key-taken");
          const created: ProjectRow = {
            id,
            rev: 1,
            updatedAt: ctx.clock(),
            status: "active",
            name,
            key: input.key,
            initials: initialsOf(name),
            tint: "blue",
            description: input.description?.trim() ?? "",
            template: input.template,
            startDate,
            endDate,
            // Health is a manual status chip: unknown until someone sets it (never invented).
            health: null,
            statusNote: null,
            manualStatus: "planned",
            capacityHours: null,
            createdAt: ctx.clock(),
          };
          const openedTop = Math.max(0, ...(await projectsTable(db).toArray()).map((other) => other.openedAt ?? 0));
          created.openedAt = openedTop + 1;
          await projectsTable(db).add(created);
          await workflowsTable(db).add({ projectId: id, rev: 1, updatedAt: created.updatedAt, workflow: seedWorkflow(input.template, ctx.now()) });
          emit({ entityType: "project", entityId: id, op: "create", payload: projectPayload(created) });
          await seedPhasesInTx(db, ctx, id, seedPhases(input.template), emit);
          return created;
        },
      );
      return summaryOf(db, ctx, row);
    },

    // Undo of create: the same recoverable delete as Settings > Delete (the outbox keeps its create op, then a delete op).
    async discard(projectId) {
      const row = await projectsTable(db).get(projectId);
      if (!live(row)) throw new RepositoryError("not-found", `No project ${projectId}`);
      await deleteProject(db, ctx, projectId);
    },
  };
}

/** Kept for the settings repository: a Project the caller may read (not deleted). */
export async function requireLiveProject(db: LocalDb, projectId: string): Promise<ProjectRow> {
  if (!(await readProjectGate(db, projectId))) throw new RepositoryError("not-found", `No project ${projectId}`);
  return (await projectsTable(db).get(projectId))!;
}

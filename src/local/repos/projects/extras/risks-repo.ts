import type { Table } from "dexie";
import type { RiskPatch, RiskRepository } from "@/data/project-repositories";
import {
  riskProbabilityLevel,
  type ProjectPerson,
  type ProjectRisk,
  type RiskChecklistItem,
  type RiskHistoryEntry,
  type RiskProbability,
  type TaskComment,
} from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";
import type { EmitOp, LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { LOCAL_PERSON } from "../core/rows";
import { SELF_ID } from "./common";
import { createRow, getOwned, localPerson, personFor, projectWrite, requireText, stamp, updateRow, deleteRow } from "./common";
import { milestonesTable, riskCommentsTable, riskHistoryTable, risksTable, type RiskHistoryRow, type RiskRow } from "./rows";
import { requireReadableProject } from "./task-source";

/*
 * PJ-09 / PJ-16 register. Every change of severity, probability, status or owner appends an audit row (never deleted);
 * every write checks the revision. Free text (mitigation, trigger, close note, description, comment body) stays in rows:
 * the outbox payload carries structure only.
 */
const PRIVATE_TEXT = ["mitigation", "trigger", "closeNote", "description"] as const;
const COMMENT_TEXT = ["body"] as const;

const codeOf = (row: Pick<RiskRow, "kind" | "seq">) => `${row.kind === "risk" ? "R" : "I"}-${String(row.seq).padStart(2, "0")}`;
const iso = (ms: number) => new Date(ms).toISOString();

export const riskTables = (db: LocalDb): Table[] => [risksTable(db), riskHistoryTable(db), riskCommentsTable(db), milestonesTable(db)];

export function toRisk(row: RiskRow, person: ProjectPerson, commentCount: number, codes: ReadonlyMap<string, string>): ProjectRisk {
  const risk: ProjectRisk = {
    id: row.id,
    code: codeOf(row),
    kind: row.kind,
    title: row.title,
    severity: row.severity,
    status: row.status,
    open: row.status !== "closed",
    owner: personFor(person, row.ownerId),
    raisedBy: personFor(person, row.raisedById),
    raisedAt: row.raisedAt,
    updatedAt: iso(row.updatedAt),
    // Nothing records which tasks a risk blocks locally, so the count is 0, not a guess.
    blocksTasks: 0,
    commentCount,
    revision: row.rev,
  };
  if (row.probability !== undefined) risk.probability = row.probability;
  if (row.probabilityPercent !== undefined) risk.probabilityPercent = row.probabilityPercent;
  if (row.mitigation !== undefined) risk.mitigation = row.mitigation;
  if (row.checklist) risk.checklist = structuredClone(row.checklist);
  if (row.milestoneId !== undefined) risk.milestoneId = row.milestoneId;
  const taskIds = [...new Set([...(row.taskIds ?? []), ...(row.checklist ?? []).flatMap((item) => (item.taskId ? [item.taskId] : []))])];
  if (taskIds.length) risk.taskIds = taskIds;
  if (row.reviewBy !== undefined) {
    risk.reviewBy = row.reviewBy;
    risk.reviewCadence = "weekly";
  }
  if (row.trigger !== undefined) risk.trigger = row.trigger;
  if (row.fromRiskId !== undefined) {
    risk.fromRiskId = row.fromRiskId;
    const code = codes.get(row.fromRiskId);
    if (code) risk.fromRiskCode = code;
  }
  if (row.issueId !== undefined) {
    risk.issueId = row.issueId;
    const code = codes.get(row.issueId);
    if (code) risk.issueCode = code;
  }
  if (row.closeReason !== undefined) risk.closeReason = row.closeReason;
  if (row.closeNote !== undefined) risk.closeNote = row.closeNote;
  return risk;
}

export function createLocalRiskRepository(db: LocalDb, ctx: LocalRepoContext) {
  const codesOf = async (projectId: string): Promise<Map<string, string>> =>
    new Map((await risksTable(db).where("projectId").equals(projectId).toArray()).map((row) => [row.id, codeOf(row)]));

  const countComments = (riskId: string) => riskCommentsTable(db).where("riskId").equals(riskId).count();

  const dto = async (row: RiskRow, codes?: Map<string, string>): Promise<ProjectRisk> =>
    toRisk(row, await localPerson(db), await countComments(row.id), codes ?? (await codesOf(row.projectId)));

  const audit = async (emit: EmitOp, row: RiskRow, entry: Pick<RiskHistoryRow, "field" | "from" | "to">) => {
    const history: RiskHistoryRow = {
      id: ctx.newId(),
      projectId: row.projectId,
      riskId: row.id,
      at: ctx.now(),
      actorId: SELF_ID,
      field: entry.field,
      ...(entry.from !== undefined ? { from: entry.from } : {}),
      ...(entry.to !== undefined ? { to: entry.to } : {}),
      ...stamp(ctx),
    };
    await createRow(riskHistoryTable(db), history, "projectRiskHistory", emit);
  };

  /** Locks the revision the caller saw, applies `change` and stores the row (rev + 1, one update op). */
  const write = <T>(
    projectId: string,
    riskId: string,
    revision: number | undefined,
    change: (row: RiskRow, emit: EmitOp) => Promise<void> | void,
    shape: (saved: RiskRow) => Promise<T>,
  ) =>
    projectWrite(db, projectId, riskTables(db), async (emit) => {
      const before = await getOwned(risksTable(db), projectId, riskId, "risk");
      if (revision !== undefined && before.rev !== revision) throw new RepositoryError("conflict", "Risk changed");
      const next: RiskRow = structuredClone(before);
      await change(next, emit);
      const saved = await updateRow(risksTable(db), next, ctx, "projectRisk", emit, { ...(revision !== undefined ? { expectedRev: revision } : {}), omit: PRIVATE_TEXT, what: "risk" });
      return shape(saved);
    });

  const nextSeq = async (projectId: string, kind: RiskRow["kind"]) => {
    const rows = await risksTable(db).where("[projectId+kind]").equals([projectId, kind]).toArray();
    return rows.length ? Math.max(...rows.map((row) => row.seq)) + 1 : 1;
  };

  const repository: RiskRepository = {
    async list(projectId, { open, kind } = {}) {
      await requireReadableProject(db, projectId);
      const rows = await risksTable(db).where("projectId").equals(projectId).toArray();
      const codes = new Map(rows.map((row) => [row.id, codeOf(row)]));
      const person = await localPerson(db);
      const picked = rows
        .filter(
          (row) =>
            (open === undefined || (row.status !== "closed") === open) &&
            (kind === undefined || row.kind === kind) &&
            !(kind === "risk" && row.closeReason === "became-issue"),
        )
        .sort((a, b) => Date.parse(a.raisedAt) - Date.parse(b.raisedAt) || a.seq - b.seq || a.id.localeCompare(b.id));
      return Promise.all(picked.map(async (row) => toRisk(row, person, await countComments(row.id), codes)));
    },
    async byMilestone(projectId, milestoneId) {
      await requireReadableProject(db, projectId);
      const rows = await risksTable(db).where("projectId").equals(projectId).toArray();
      const found = rows.find((row) => row.kind === "risk" && row.status !== "closed" && row.milestoneId === milestoneId);
      return found ? dto(found) : null;
    },
    async get(projectId, riskId) {
      await requireReadableProject(db, projectId);
      return dto(await getOwned(risksTable(db), projectId, riskId, "risk"));
    },
    async history(projectId, riskId) {
      await requireReadableProject(db, projectId);
      await getOwned(risksTable(db), projectId, riskId, "risk");
      const person = await localPerson(db);
      const rows = await riskHistoryTable(db).where("riskId").equals(riskId).toArray();
      rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
      return rows.map(
        (row): RiskHistoryEntry => ({
          id: row.id,
          at: row.at,
          actor: personFor(person, row.actorId),
          field: row.field,
          ...(row.from !== undefined ? { from: row.from } : {}),
          ...(row.to !== undefined ? { to: row.to } : {}),
        }),
      );
    },
    async comments(projectId, riskId) {
      await requireReadableProject(db, projectId);
      await getOwned(risksTable(db), projectId, riskId, "risk");
      const person = await localPerson(db);
      const rows = await riskCommentsTable(db).where("riskId").equals(riskId).toArray();
      rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
      return rows.map((row): TaskComment => ({ id: row.id, author: personFor(person, row.authorId), at: row.at, body: row.body }));
    },
    addComment(projectId, riskId, body) {
      const text = body.trim();
      if (!text) return Promise.reject(new RepositoryError("invalid", "Empty comment"));
      return projectWrite(db, projectId, riskTables(db), async (emit) => {
        await getOwned(risksTable(db), projectId, riskId, "risk");
        const row = await createRow(
          riskCommentsTable(db),
          { id: ctx.newId(), projectId, riskId, at: ctx.now(), authorId: SELF_ID, body: text, ...stamp(ctx) },
          "projectRiskComment",
          emit,
          COMMENT_TEXT,
        );
        return { id: row.id, author: await localPerson(db), at: row.at, body: row.body } satisfies TaskComment;
      });
    },
    update(projectId, riskId, patch: RiskPatch, revision) {
      if (patch.title !== undefined && !patch.title.trim()) return Promise.reject(new RepositoryError("invalid", "Title required"));
      if (patch.ownerId !== undefined && patch.ownerId !== SELF_ID) {
        // A one-person Project has exactly one possible owner.
        return Promise.reject(new RepositoryError("invalid", "Unknown owner"));
      }
      const percent = patch.probabilityPercent;
      if (percent !== undefined && (!Number.isInteger(percent) || percent < 0 || percent > 100)) {
        return Promise.reject(new RepositoryError("invalid", "Probability must be 0-100"));
      }
      return write(
        projectId,
        riskId,
        revision,
        async (row, emit) => {
          if (percent !== undefined) {
            if (row.kind === "issue") throw new RepositoryError("invalid", "Issues have no probability");
            const level = riskProbabilityLevel(percent);
            if (level !== row.probability) await audit(emit, row, { field: "probability", ...(row.probability ? { from: row.probability } : {}), to: level });
            row.probability = level;
            row.probabilityPercent = percent;
          }
          if (patch.probability !== undefined && percent === undefined) {
            const level: RiskProbability = patch.probability;
            if (row.kind === "issue") throw new RepositoryError("invalid", "Issues have no probability");
            if (level !== row.probability) await audit(emit, row, { field: "probability", ...(row.probability ? { from: row.probability } : {}), to: level });
            row.probability = level;
            // A band picked by hand no longer matches an earlier exact percentage.
            delete row.probabilityPercent;
          }
          if (patch.severity !== undefined && patch.severity !== row.severity) {
            await audit(emit, row, { field: "severity", from: row.severity, to: patch.severity });
            row.severity = patch.severity;
          }
          if (patch.status !== undefined && patch.status !== row.status) {
            if (row.status === "closed") throw new RepositoryError("invalid", "Closed items are not reopened here");
            await audit(emit, row, { field: "status", from: row.status, to: patch.status });
            row.status = patch.status;
          }
          if (patch.title !== undefined) row.title = patch.title.trim();
          if (patch.mitigation !== undefined) row.mitigation = patch.mitigation;
        },
        dto,
      );
    },
    setChecklistItem(projectId, riskId, itemId, patch, revision) {
      return write(
        projectId,
        riskId,
        revision,
        (row) => {
          const item = row.checklist?.find((candidate) => candidate.id === itemId);
          if (!item) throw new RepositoryError("not-found", `No checklist item ${itemId}`);
          if (patch.done !== undefined) {
            item.done = patch.done;
            if (patch.done) {
              item.person = LOCAL_PERSON;
              item.doneOn = ctx.today();
            } else {
              delete item.doneOn;
              delete item.person;
            }
          }
          if (patch.taskId !== undefined) item.taskId = patch.taskId;
        },
        dto,
      );
    },
    close(projectId, riskId, { reason, note }, revision) {
      return write(
        projectId,
        riskId,
        revision,
        async (row, emit) => {
          if (row.status === "closed") throw new RepositoryError("invalid", "Already closed");
          await audit(emit, row, { field: "closed", from: row.status, to: reason });
          row.status = "closed";
          row.closeReason = reason;
          if (note?.trim()) row.closeNote = note.trim();
        },
        dto,
      );
    },
    resolve(projectId, riskId, resolution, revision) {
      if (!resolution.trim()) return Promise.reject(new RepositoryError("invalid", "Resolution note required"));
      return write(
        projectId,
        riskId,
        revision,
        async (row, emit) => {
          if (row.kind !== "issue") throw new RepositoryError("invalid", "Only issues are resolved");
          if (row.status === "closed") throw new RepositoryError("invalid", "Already closed");
          await audit(emit, row, { field: "closed", from: row.status, to: "resolved" });
          row.status = "closed";
          row.closeReason = "resolved";
          row.closeNote = resolution.trim();
        },
        dto,
      );
    },
    convert(projectId, riskId, revision) {
      return projectWrite(db, projectId, riskTables(db), async (emit) => {
        const source = await getOwned(risksTable(db), projectId, riskId, "risk");
        if (source.rev !== revision) throw new RepositoryError("conflict", "Risk changed");
        if (source.kind !== "risk" || source.status === "closed") throw new RepositoryError("invalid", "Only open risks convert");
        const seq = await nextSeq(projectId, "issue");
        const issueId = ctx.newId();
        const issue: RiskRow = {
          id: issueId,
          projectId,
          seq,
          kind: "issue",
          title: source.title,
          severity: source.severity,
          status: "open",
          ownerId: source.ownerId,
          raisedById: SELF_ID,
          raisedAt: ctx.now(),
          ...(source.milestoneId !== undefined ? { milestoneId: source.milestoneId } : {}),
          ...(source.taskIds ? { taskIds: [...source.taskIds] } : {}),
          fromRiskId: source.id,
          ...stamp(ctx),
        };
        const next: RiskRow = { ...structuredClone(source), status: "closed", closeReason: "became-issue", issueId };
        await audit(emit, source, { field: "converted", from: codeOf(source), to: codeOf(issue) });
        await updateRow(risksTable(db), next, ctx, "projectRisk", emit, { expectedRev: revision, omit: PRIVATE_TEXT, what: "risk" });
        await createRow(risksTable(db), issue, "projectRisk", emit, PRIVATE_TEXT);
        await audit(emit, issue, { field: "converted", from: codeOf(source), to: codeOf(issue) });
        return toRisk(issue, await localPerson(db), 0, new Map([[source.id, codeOf(source)], [issue.id, codeOf(issue)]]));
      });
    },
  };

  /** PRJ-4 register items (used by projectWork): same table, same rules as the register above. */
  const createItem = (
    projectId: string,
    input: { kind: "RISK" | "ISSUE"; title: string; description: string; severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"; mitigation: string; probability: number | null },
  ) =>
    projectWrite(db, projectId, riskTables(db), async (emit) => {
      const title = requireText(input.title, "Title");
      const kind = input.kind === "RISK" ? "risk" : "issue";
      if (kind === "risk" && (input.probability === null || !Number.isInteger(input.probability) || input.probability < 0 || input.probability > 100)) {
        throw new RepositoryError("invalid", "A risk needs a probability of 0-100");
      }
      if (kind === "issue" && input.probability !== null) throw new RepositoryError("invalid", "Issues have no probability");
      const row: RiskRow = {
        id: ctx.newId(),
        projectId,
        seq: await nextSeq(projectId, kind),
        kind,
        title,
        severity: input.severity.toLowerCase() as RiskRow["severity"],
        status: "open",
        ownerId: SELF_ID,
        raisedById: SELF_ID,
        raisedAt: ctx.now(),
        ...(input.description.trim() ? { description: input.description.trim() } : {}),
        ...(input.mitigation.trim() ? { mitigation: input.mitigation.trim() } : {}),
        ...(kind === "risk" ? { probability: riskProbabilityLevel(input.probability!), probabilityPercent: input.probability! } : {}),
        ...stamp(ctx),
      };
      await createRow(risksTable(db), row, "projectRisk", emit, PRIVATE_TEXT);
      await audit(emit, row, { field: "created" });
      return row.id;
    });

  const deleteItem = (projectId: string, itemId: string) =>
    projectWrite(db, projectId, riskTables(db), async (emit) => {
      const row = await getOwned(risksTable(db), projectId, itemId, "risk");
      // History and comments of the item go with it; each leaves a tombstone and a delete op.
      for (const entry of await riskHistoryTable(db).where("riskId").equals(itemId).toArray()) await deleteRow(db, riskHistoryTable(db), entry, ctx, "projectRiskHistory", emit);
      for (const entry of await riskCommentsTable(db).where("riskId").equals(itemId).toArray()) await deleteRow(db, riskCommentsTable(db), entry, ctx, "projectRiskComment", emit);
      await deleteRow(db, risksTable(db), row, ctx, "projectRisk", emit);
    });

  const addChecklist = (projectId: string, itemId: string, title: string) =>
    write(
      projectId,
      itemId,
      undefined,
      (row) => {
        const item: RiskChecklistItem = { id: ctx.newId(), text: requireText(title, "Title"), done: false };
        row.checklist = [...(row.checklist ?? []), item];
      },
      async () => undefined,
    );

  const removeChecklist = (projectId: string, itemId: string, checklistId: string) =>
    write(
      projectId,
      itemId,
      undefined,
      (row) => {
        if (!row.checklist?.some((item) => item.id === checklistId)) throw new RepositoryError("not-found", `No checklist item ${checklistId}`);
        row.checklist = row.checklist.filter((item) => item.id !== checklistId);
      },
      async () => undefined,
    );

  return { repository, createItem, deleteItem, addChecklist, removeChecklist };
}

export type LocalRiskParts = ReturnType<typeof createLocalRiskRepository>;

/*
 * Deleting and restoring a linked Project. The server asks for the account password, so this is an online action and
 * never an outbox row: the password lives in the one request it is sent in and is stored nowhere.
 */
import type { LocalDb } from "../db";
import { joinKey } from "./ctx";
import type { SyncEngine } from "./engine";
import { projectsTable } from "../repos/projects/core/rows";
import { idsTable, readLink, readScopes, recordsTable, scopeKey, stateTable } from "./tables";
import type { PushResult, SyncTransport } from "./transport";
import type { ScopeRow } from "./types";
import { allocationsTable } from "../repos/projects/extras/rows";
import { planRecord } from "./plan-record";

/** The server revision of a deleted Project: a restore names it. Not a secret. */
const revisionKey = (projectLocalId: string) => `syncProjectDeleted:${projectLocalId}`;

export class ProjectLifecycleError extends Error {
  constructor(
    readonly code: string,
    /** The server's revision, when it names one. */
    readonly revision?: number,
  ) {
    super(code);
    this.name = "ProjectLifecycleError";
  }
}

export function createProjectLifecycle(options: { db: LocalDb; engine: Pick<SyncEngine, "runOnce">; transport: SyncTransport; sessionAccountId: () => Promise<string | null> }) {
  const { db, engine, transport } = options;

  async function send(operation: "PROJECT_DELETE" | "PROJECT_RESTORE", resourceId: string, baseRevision: number, password: string): Promise<PushResult> {
    const link = await readLink(db);
    if (!link || link.status === "off") throw new ProjectLifecycleError("SYNC_OFF");
    if ((await options.sessionAccountId()) !== link.accountId) throw new ProjectLifecycleError("ACCOUNT_MISMATCH");
    const personal = (await stateTable(db).get(scopeKey(""))) as ScopeRow | undefined;
    if (!personal?.epoch) throw new ProjectLifecycleError("NOT_SYNCED");
    const operations = [{ clientMutationId: crypto.randomUUID(), operation, resourceId, baseRevision, body: { password } }];
    const [result] = await transport.push(JSON.stringify({ epoch: personal.epoch, operations }));
    const outcome = result!.status === "DUPLICATE" ? result!.originalStatus : result!.status;
    if (outcome !== "APPLIED") throw new ProjectLifecycleError(result!.error?.code ?? "UNKNOWN", result!.error?.server?.revision);
    return result!;
  }

  const projectRecord = (projectLocalId: string) => recordsTable(db).where("localKey").equals(joinKey("PROJECT", projectLocalId)).first();

  return {
    /** Projects whose deletion or restoration here still has to be confirmed in the cloud with the password. */
    async pending(): Promise<{ projectId: string; name: string; action: "delete" | "restore" }[]> {
      const out: { projectId: string; name: string; action: "delete" | "restore" }[] = [];
      const scopes = await readScopes(db);
      for (const project of await projectsTable(db).toArray()) {
        if (project.deletedAt === undefined) continue;
        const mapped = await idsTable(db).get(joinKey("PROJECT", project.id));
        const serverId = mapped ? mapped.server.slice("PROJECT|".length) : project.id;
        const feed = scopes.find((s) => s.projectId === serverId);
        // Deleted for good (or past its recovery window): nothing to restore, and nothing left to delete. The stored
        // deadline also covers a device that can not ask again.
        if (feed?.status === "DELETED" && !(Date.parse(feed.recoverableUntil ?? "") > Date.now())) continue;
        // Gone from the cloud: restoring it there is the only way back (the app's own recovery refuses).
        const gone = project.serverDeleted || !!(await db.meta.get(revisionKey(project.id)));
        if (gone) out.push({ projectId: project.id, name: project.name, action: "restore" });
        else if ((await projectRecord(project.id))?.rev) out.push({ projectId: project.id, name: project.name, action: "delete" });
      }
      return out;
    },
    /** Unsent work goes first: nothing of a deleted Project can be sent. */
    async remove(projectLocalId: string, password: string): Promise<void> {
      await engine.runOnce();
      const record = await projectRecord(projectLocalId);
      if (!record?.rev) throw new ProjectLifecycleError("NOT_SYNCED");
      const result = await send("PROJECT_DELETE", record.id, record.rev, password);
      await db.meta.put({ key: revisionKey(projectLocalId), value: result.resource?.revision ?? record.rev + 1 });
      await engine.runOnce();
    },
    /** `revision` of the deleted Project; a device that deleted it knows it. Only inside the server's recovery window. */
    async restore(projectLocalId: string, password: string, revision?: number): Promise<void> {
      const mapped = await idsTable(db).get(joinKey("PROJECT", projectLocalId));
      const serverId = mapped ? mapped.server.slice("PROJECT|".length) : projectLocalId;
      const record = await projectRecord(projectLocalId);
      const known = revision ?? ((await db.meta.get(revisionKey(projectLocalId)))?.value as number | undefined) ?? record?.shadow?.rev ?? record?.rev;
      if (known === undefined) throw new ProjectLifecycleError("REVISION_UNKNOWN");
      const result = await send("PROJECT_RESTORE", serverId, known, password);
      await db.meta.delete(revisionKey(projectLocalId));
      if (result.scope) {
        const scope = (await stateTable(db).get(scopeKey(result.scope.scopeId))) as ScopeRow | undefined;
        await stateTable(db).put({
          ...(scope ?? { key: scopeKey(result.scope.scopeId), scopeId: result.scope.scopeId, gen: 0, sweeping: false, mode: "READ_WRITE" }),
          projectId: serverId, own: true, status: "ACTIVE", epoch: result.scope.epoch, cursor: undefined,
        } as ScopeRow);
      }
      await engine.runOnce();
      // The owner's seat is new: planned time is filed again under a new assignment.
      for (const row of await allocationsTable(db).where("projectId").equals(projectLocalId).toArray()) {
        await planRecord(db, "PROJECT_TASK_ASSIGNMENT", `assign:${row.taskId}`);
        await planRecord(db, "PROJECT_ALLOCATION", row.id);
      }
      await engine.runOnce();
    },
  };
}

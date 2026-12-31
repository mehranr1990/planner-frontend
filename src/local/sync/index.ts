/*
 * Client sync engine (P18): the programmatic path to Turn on Sync. No UI is wired yet and nothing here runs unless
 * a caller creates an engine and calls `enable` after `preview`.
 */
import type { ApiClient } from "@/api/client";
import { catalogVersion } from "@/data/api/api-retention";
import type { LocalDb, ProfileId } from "../db";
import { createHttpFileBytes } from "./adapters/file-bytes";
import { probeLocalSession } from "../account/probe";
import { createSyncEngine, type SyncEngine } from "./engine";
import { createSyncRegistry } from "./registry";
import { createSaturdayWeek } from "./week-start";
import { createHttpTransport, SyncHttpError } from "./transport";
import { sessionStamp } from "@/api/session-stamp";

export * from "./engine";
export * from "./types";
export { createSyncRegistry } from "./registry";
export { createHttpTransport } from "./transport";

export function createAppSyncEngine(options: { db: LocalDb; profileId: ProfileId; client: ApiClient; apiOrigin: string }) {
  return createSyncEngine({
    db: options.db,
    profileId: options.profileId,
    registry: createSyncRegistry({ retentionPolicyVersion: () => catalogVersion(options.client, "PROJECT"), files: createHttpFileBytes({ baseUrl: options.apiOrigin }), saturdayWeek: createSaturdayWeek({ baseUrl: options.apiOrigin }) }),
    transport: createHttpTransport({ baseUrl: options.apiOrigin }),
    sessionAccountId: async () => {
      const probe = await probeLocalSession(options.client);
      if (probe.kind === "signed-in") return probe.userId;
      if (probe.kind === "signed-out") return null;
      // "Wait" is not "offline": the person is told which it is.
      if (probe.reason === "rate-limited") throw new SyncHttpError(429, "RATE_LIMITED", probe.retryAfterSeconds ?? 60);
      throw new Error("session unknown");
    },
    sessionStamp,
  });
}
import { createProjectLifecycle } from "./project-lifecycle";

export { createProjectLifecycle, ProjectLifecycleError } from "./project-lifecycle";

export function createAppProjectLifecycle(options: { db: LocalDb; engine: Pick<SyncEngine, "runOnce">; client: ApiClient; apiOrigin: string }) {
  return createProjectLifecycle({
    db: options.db,
    engine: options.engine,
    transport: createHttpTransport({ baseUrl: options.apiOrigin }),
    sessionAccountId: async () => {
      const probe = await probeLocalSession(options.client);
      return probe.kind === "signed-in" ? probe.userId : null;
    },
  });
}

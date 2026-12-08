import type { ResponseData } from "@/api/client";

export type EffectiveConfiguration = ResponseData<"/api/v1/platform/configuration", "get">;

/** Missing definitions on a successful read use the documented server defaults. A failed read never does. */
export function configurationCapabilities(data: EffectiveConfiguration | undefined, live: boolean, failed = false) {
  const value = (key: string) => data?.items.find(i => i.key === key)?.value;
  const limit = value("uploads.maxBytes");
  const invalidFlags=["modules.tasks.enabled","modules.files.enabled"].some(key=>value(key)!==undefined&&typeof value(key)!=="boolean");
  const invalidLimit=limit!==undefined&&(typeof limit!=="number"||!Number.isSafeInteger(limit)||limit<=0);
  const expired=data?.items.some(item=>item.nextChangeAt!==null&&Date.parse(item.nextChangeAt)<=Date.now())??false;
  const known = !live || (!!data && !failed&&!invalidFlags&&!invalidLimit&&!expired);
  return {
    known,
    tasksEnabled: known && value("modules.tasks.enabled") !== false,
    filesEnabled: known && value("modules.files.enabled") !== false,
    maxBytes: known ? typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : 10485760 : null,
    defaultPriority: value("tasks.defaultPriority"),
  };
}

export function configurationRefreshMs(data: EffectiveConfiguration | undefined, now = Date.now()) {
  const next = data?.items.flatMap(i => i.nextChangeAt ? [Date.parse(i.nextChangeAt)] : []).filter(n => Number.isFinite(n)) ?? [];
  return Math.max(1000, Math.min(30000, ...next.map(at => at - now)));
}

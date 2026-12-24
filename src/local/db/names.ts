import type { ProfileId } from "./types";

export const DEVICE_PROFILE: ProfileId = "device";
export const REGISTRY_DB_NAME = "planexa-local-registry";

export function dbNameFor(profile: ProfileId): string {
  return `planexa-local-${profile}`;
}

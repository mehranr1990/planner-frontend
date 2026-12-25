/*
 * P16: the local (on-device) tree is one document that never talks to the API. Shared hooks that are "live API" aware
 * (platform configuration, ...) must treat it like the mock mode: no request, documented local defaults.
 * Set once by the local providers at module load; online code never sets it.
 */
let local = false;
export const markLocalTree = (): void => {
  local = true;
};
export const isLocalTree = (): boolean => local;

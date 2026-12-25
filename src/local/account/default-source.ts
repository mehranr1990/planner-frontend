import { apiOrigin } from "@/api/config";
import { getApiClient, isLiveApi } from "@/api/runtime";
import { createLocalSessionSource, type LocalSessionSource } from "./source";

/** A mock build with no API origin has nothing to ask: no request at all, the answer is "unknown". */
function hasApi(): boolean {
  try {
    return isLiveApi() || apiOrigin() !== "";
  } catch {
    return false;
  }
}

/** The source the boot code uses: the app's one API client, probed lazily on first boot. */
export function createDefaultLocalSessionSource(): LocalSessionSource {
  return createLocalSessionSource({ getClient: getApiClient, enabled: hasApi });
}

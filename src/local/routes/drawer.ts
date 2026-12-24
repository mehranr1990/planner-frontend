// Drawer-vs-page decision for task detail (parity with the online @drawer intercepting route).
// The marker lives in history.state and carries the document's boot id: history.state survives a reload,
// but a refresh must render the page form (spike lesson R4), so a marker from an earlier document is ignored.
import { matchRoute, type RouteRow } from "./table";

export const STATE_KEY = "planexaLocal";

export interface LocalHistoryMarker {
  boot: string;
  drawer?: boolean;
  /** Logical href (path + search) of the page the drawer was opened over. */
  from?: string;
}

export function makeState(boot: string, marker: Omit<LocalHistoryMarker, "boot"> = {}): Record<string, LocalHistoryMarker> {
  return { [STATE_KEY]: { boot, ...marker } };
}

export function readMarker(state: unknown, boot: string): LocalHistoryMarker | null {
  if (typeof state !== "object" || state === null) return null;
  const marker = (state as Record<string, unknown>)[STATE_KEY];
  if (typeof marker !== "object" || marker === null) return null;
  const value = marker as LocalHistoryMarker;
  return value.boot === boot ? value : null;
}

/** Drawer form: in-app navigation from the task list to a task detail. Everything else is the page form. */
export function wantsDrawer(fromLogicalPath: string, toLogicalPath: string, table?: readonly RouteRow[]): boolean {
  const to = matchRoute(toLogicalPath, table);
  const from = matchRoute(fromLogicalPath, table);
  return !!to?.row.drawerCapable && from?.row.screen === "tasks";
}

/** What to render for the current history entry. `from` is the background page of a drawer. */
export function drawerFor(state: unknown, boot: string, logicalPath: string, table?: readonly RouteRow[]): { drawer: boolean; from: string | null } {
  const marker = readMarker(state, boot);
  const detail = matchRoute(logicalPath, table)?.row.drawerCapable === true;
  if (!detail || !marker?.drawer || !marker.from) return { drawer: false, from: null };
  return { drawer: true, from: marker.from };
}

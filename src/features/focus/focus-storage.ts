import type { FocusSession } from "./domain/timer";
import type { PendingFocusEntry } from "./focus-store";

/*
 * The storage seam of the Focus stores (P15). Online it is never installed: the session and the unsent-cycle
 * queue stay in localStorage (focus-scope keys), exactly as before. The local tree installs one backed by the
 * profile database (attachFocusStorage in focus-store), so the active session and the pending cycles live in
 * that profile's DB and another account's profile can never see them.
 */

export interface FocusSnapshot {
  session: FocusSession | null;
  pending: readonly PendingFocusEntry[];
}

export interface FocusStorageSave extends FocusSnapshot {
  /** Pending entries this tab knew and has since removed (confirmed or discarded). Others' entries are never dropped. */
  removedOpIds: readonly string[];
}

export interface FocusStorageSeam {
  load(): Promise<FocusSnapshot>;
  /** ONE atomic write of the session and the queue. */
  save(save: FocusStorageSave): Promise<void>;
  /** Another tab wrote this profile's Focus rows. Returns the unsubscribe function. */
  subscribe?(onExternalChange: () => void): () => void;
}

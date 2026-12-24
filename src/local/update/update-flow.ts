// Update decision machine. Nothing here ever reloads on its own: only a user click on "Update" can
// lead to reload(), and only this tab, only after the new worker took control.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { getDirtySources, hasActiveTimer, persistAllDirty, type DirtySourceInfo } from "./dirty-guard";
import { useUpdateEnv, type SwSnapshot, type UpdateEnv } from "./env";
import { broadcast } from "./multi-tab";

export interface NeedsSaveItem {
  id: string;
  kind: DirtySourceInfo["kind"];
  reason: "timer" | "persist-failed" | "dirty";
}

export type UpdateState =
  | { status: "idle" }
  | { status: "available"; version?: string }
  | { status: "later"; version?: string }
  | { status: "applying"; version?: string }
  | { status: "needs-save"; version?: string; items: NeedsSaveItem[] }
  | { status: "applied-reload-required" }
  | { status: "error"; message: string };

export interface UpdateFlow {
  state: UpdateState;
  update(): Promise<void>;
  later(): void;
}

const LATER_PREFIX = "planexa-local:update-later:";

type Phase =
  | { kind: "none" }
  | { kind: "applying"; baseChanges: number; baseChanged: boolean; reloaded: boolean }
  | { kind: "needs-save"; items: NeedsSaveItem[] }
  | { kind: "error"; message: string };

const IDLE: UpdateState = { status: "idle" };

function sameState(a: UpdateState, b: UpdateState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class UpdateController {
  private phase: Phase = { kind: "none" };
  private laterVersions = new Set<string>();
  private listeners = new Set<() => void>();
  private cached: UpdateState = IDLE;
  private unsub: (() => void) | null = null;
  private inFlight = false;
  private reloadOverride: (() => void) | undefined;
  get reloadFn() {
    return this.reloadOverride;
  }

  /** The latest `reload` option of the hook (read when an update finishes, not at render). */
  setReload(reload: (() => void) | undefined) {
    this.reloadOverride = reload;
  }

  constructor(
    private env: UpdateEnv,
    private reload: () => void,
  ) {}

  private laterKey(v: string | undefined) {
    return LATER_PREFIX + (v ?? "unknown");
  }

  private isLater(v: string | undefined): boolean {
    if (this.laterVersions.has(v ?? "unknown")) return true;
    try {
      return this.env.session?.getItem(this.laterKey(v)) === "1";
    } catch {
      return false;
    }
  }

  private compute(): UpdateState {
    const s: SwSnapshot = this.env.swStore.getSnapshot();
    const p = this.phase;
    if (p.kind === "applying") return { status: "applying", version: s.waitingVersion };
    if (p.kind === "needs-save") return { status: "needs-save", version: s.waitingVersion, items: p.items };
    if (p.kind === "error") return { status: "error", message: p.message };
    if (s.controllerChangedSincePageLoad) return { status: "applied-reload-required" };
    if (s.error && s.waiting) return { status: "error", message: s.error };
    if (s.waiting) {
      return this.isLater(s.waitingVersion)
        ? { status: "later", version: s.waitingVersion }
        : { status: "available", version: s.waitingVersion };
    }
    return IDLE;
  }

  /** Reload only for a click-initiated apply, exactly once, after the controller really changed. */
  private maybeReload() {
    const p = this.phase;
    if (p.kind !== "applying" || p.reloaded) return;
    const s = this.env.swStore.getSnapshot();
    const changed =
      (s.controllerChanges ?? 0) > p.baseChanges || (!p.baseChanged && !!s.controllerChangedSincePageLoad);
    if (!changed) return;
    p.reloaded = true;
    // Edits typed after the first persist (while the new worker took over) are saved before the reload.
    void persistAllDirty().then(() => this.reload());
  }

  private refresh = () => {
    this.maybeReload();
    const next = this.compute();
    if (!sameState(next, this.cached)) {
      this.cached = next;
      for (const l of [...this.listeners]) l();
    }
  };

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    if (this.listeners.size === 1) {
      this.unsub = this.env.swStore.subscribe(this.refresh);
      this.refresh();
    }
    return () => {
      this.listeners.delete(cb);
      if (this.listeners.size === 0) {
        this.unsub?.();
        this.unsub = null;
      }
    };
  };

  getSnapshot = (): UpdateState => {
    if (this.listeners.size === 0) this.cached = this.compute(); // no subscription yet: stay fresh
    return this.cached;
  };

  later = () => {
    const v = this.env.swStore.getSnapshot().waitingVersion;
    this.laterVersions.add(v ?? "unknown");
    try {
      this.env.session?.setItem(this.laterKey(v), "1");
    } catch {
      /* in-memory set above still hides it for this page life */
    }
    if (this.phase.kind === "needs-save") this.phase = { kind: "none" };
    broadcast(this.env, { type: "update-later", version: v });
    this.refresh();
  };

  update = async (): Promise<void> => {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const s0 = this.env.swStore.getSnapshot();
      this.phase = {
        kind: "applying",
        baseChanges: s0.controllerChanges ?? 0,
        baseChanged: !!s0.controllerChangedSincePageLoad,
        reloaded: false,
      };
      this.refresh();

      const { failures } = await persistAllDirty();
      const items: NeedsSaveItem[] = failures.map((f) => ({ id: f.id, kind: f.kind, reason: "persist-failed" }));
      if (hasActiveTimer()) {
        // A running timer is never reloaded away: the user must stop/save it first.
        for (const d of getDirtySources()) {
          if (d.kind === "timer" && !items.some((i) => i.id === d.id)) items.push({ id: d.id, kind: d.kind, reason: "timer" });
        }
      }
      if (items.length > 0) {
        this.phase = { kind: "needs-save", items };
        this.refresh();
        return;
      }

      try {
        await this.env.applyUpdate();
      } catch (e) {
        this.phase = { kind: "error", message: e instanceof Error ? e.message : String(e) };
        this.refresh();
        return;
      }
      // The controllerchange may already have been delivered while awaiting.
      this.refresh();
    } finally {
      this.inFlight = false;
    }
  };

  dismissError = () => {
    if (this.phase.kind === "error" || this.phase.kind === "needs-save") {
      this.phase = { kind: "none" };
      this.refresh();
    }
  };
}

export function useUpdateFlow(opts: { reload?: () => void } = {}): UpdateFlow {
  const env = useUpdateEnv();
  const c = useMemo(() => {
    const controller: UpdateController = new UpdateController(env, () => (controller.reloadFn ?? env.reload)());
    return controller;
  }, [env]);
  useEffect(() => {
    c.setReload(opts.reload);
  });
  const state = useSyncExternalStore(c.subscribe, c.getSnapshot, () => IDLE);
  return { state, update: c.update, later: c.later };
}

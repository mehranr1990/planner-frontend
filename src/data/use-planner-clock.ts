"use client";

import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
const minute = () => Math.floor(Date.now() / 60_000);
const zero = () => 0;
const noSubscription = () => () => {};

function schedule() {
  if (timer !== undefined || listeners.size === 0) return;
  timer = setTimeout(() => {
    timer = undefined;
    for (const listener of listeners) listener();
    schedule();
  }, 60_000 - (Date.now() % 60_000) + 5);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  schedule();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}

/** One shared minute-boundary timer; the mock/demo clock never subscribes. */
export function usePlannerMinuteTick(enabled: boolean): number {
  return useSyncExternalStore(enabled ? subscribe : noSubscription, enabled ? minute : zero, zero);
}

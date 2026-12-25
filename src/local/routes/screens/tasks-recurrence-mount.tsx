"use client";

import { useEffect } from "react";
import { getPlannerToday } from "@/data/clock";
import { useLocalProfile } from "../../repos/provider";
import type { LocalDb } from "../../db";
import { createProfileRecurrences } from "./tasks-panels-seam";

/*
 * Recurring tasks are real tasks: this materialises the occurrence tasks of every series (and converts round-2 data)
 * once per profile open, and again when the planner day changes while the app stays open (the online adapter does the
 * same catch-up on every task load, api-tasks-repository.ts loadRecurrences). The function is idempotent inside its
 * transaction, so a second tab, a refresh or StrictMode's double effect cannot create a second task. Errors are
 * swallowed on purpose (titles are private; the next open or the next series write retries): nothing here is logged.
 */
const lastRun = new WeakMap<LocalDb, string>();

async function run(db: LocalDb): Promise<void> {
  const day = getPlannerToday();
  if (lastRun.get(db) === day) return;
  lastRun.set(db, day);
  try {
    await createProfileRecurrences(db).materialiseAll();
  } catch {
    lastRun.delete(db);
  }
}

/** Mount once inside the local profile provider (next to HabitsReminderWatcher in boot/local-providers.tsx). */
export function TaskRecurrenceMaterialiser() {
  const { db } = useLocalProfile();
  useEffect(() => {
    if (!db) return;
    void run(db);
    const onVisible = () => {
      if (document.visibilityState === "visible") void run(db);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [db]);
  return null;
}

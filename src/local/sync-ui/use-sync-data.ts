"use client";

/* Local reads for the Sync settings: status, set-aside entries and a readable name per record. No network. */
import { useEffect, useState } from "react";
import { subscribeLocalChanges, type LocalDb } from "../db";
import { createAdapterCtx } from "../sync/ctx";
import { BILL_MARK, billMark, type BillMark } from "../sync/bill-marks";
import { readCloudOnly, type CloudOnlyItem } from "../sync/cloud-only";
import { createSyncRegistry } from "../sync/registry";
import { recordsTable } from "../sync/tables";
import type { RecoveryRow } from "../sync/types";
import type { SyncContextValue } from "./context";
import { isOn, type EngineStatus } from "./view";

export interface ItemName {
  type: string;
  name?: string;
  /** Set for a tick that has no expense yet. */
  mark?: BillMark;
}

export interface SyncData {
  status: EngineStatus | null;
  recovery: RecoveryRow[];
  names: Record<string, ItemName>;
  /** Cloud data this app has no screen for, shown read only. */
  cloudOnly: CloudOnlyItem[];
}

const NAME_FIELDS = ["title", "name", "filename", "text", "body", "weekStartDate", "localDate", "date"];
export function nameIn(fields: unknown): string | undefined {
  if (!fields || typeof fields !== "object") return undefined;
  for (const key of NAME_FIELDS) {
    const value = (fields as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
  }
  return undefined;
}

/** `setAsideCopies` name what no longer exists here (deleted, then changed on another device). */
export async function namesOf(db: LocalDb, keys: string[], setAsideCopies: RecoveryRow[] = []): Promise<Record<string, ItemName>> {
  const registry = createSyncRegistry({ retentionPolicyVersion: async () => "" });
  const ctx = createAdapterCtx(db, Date.now);
  const out: Record<string, ItemName> = {};
  for (const key of keys) {
    const type = key.slice(0, key.indexOf("|"));
    const record = await recordsTable(db).get(key);
    let name = nameIn(record?.base);
    const adapter = registry.adapters.find((a) => a.type === type);
    if (record && adapter) {
      // Best effort: the current local title is better than the last agreed one.
      const tables = [...new Set([...adapter.tables, "syncRecords", "syncIds", "syncOps"])].map((t) => db.table(t));
      const local = await db.transaction("rw", tables, () => adapter.read(ctx, record.localId)).catch(() => null);
      name = nameIn(local?.fields) ?? name;
    }
    const copy = setAsideCopies.find((entry) => entry.recordKey === key);
    name ??= nameIn(copy?.local) ?? nameIn(copy?.remote);
    const mark = type === "FINANCE_TRANSACTION" && record?.waiting === BILL_MARK ? await billMark(db, record.localId) : null;
    out[key] = { type, ...(name ? { name } : {}), ...(mark ? { mark, name: mark.name } : {}) };
  }
  return out;
}

const EMPTY: SyncData = { status: null, recovery: [], names: {}, cloudOnly: [] };

export function useSyncData(sync: SyncContextValue | null, revision: number): SyncData {
  const [data, setData] = useState<SyncData>(EMPTY);
  useEffect(() => {
    if (!sync) return;
    let alive = true;
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const mine = ++sequence;
      const [status, recovery] = await Promise.all([sync.engine.status(), sync.engine.listRecovery()]);
      const keys = new Set([...status.held, ...status.refused, ...status.waiting].map((x) => x.record).concat(status.keptLocal, status.unapplied ?? [], status.differs ?? [], (status.acknowledged ?? []).map((x) => x.record), recovery.map((r) => r.recordKey)));
      // The lists are only shown while Sync is on.
      const names = isOn(status) ? await namesOf(sync.db, [...keys], recovery) : {};
      const cloudOnly = isOn(status) ? await readCloudOnly(sync.db) : [];
      if (alive && mine === sequence) setData({ status, recovery, names, cloudOnly });
    };
    const reload = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load().catch((error) => console.error("Sync status unreadable", error)), 50);
    };
    reload();
    // Another tab's cycle or choice.
    const off = subscribeLocalChanges(sync.db.name, reload);
    return () => {
      alive = false;
      clearTimeout(timer);
      off();
    };
  }, [sync, revision]);
  return data;
}

"use client";

// Gives the online LabelsPanel / RecurrencePanel local repositories. Both panels read `useRepositories().personalGap`
// (the API client services) and render nothing without it, so no online file needs to change: this wrapper
// re-provides the Repositories context with a `personalGap` stand-in that implements ONLY what the two panels call
// (labels.*, recurrence.*, occurrences.*, taskRecords.getById). It is scoped to the wrapped subtree on purpose:
// other screens test `personalGap` for API-only features (child tasks, server capture parsing, hierarchy), and
// those must keep seeing "no API".
import { useMemo, type ReactNode } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import type { Repositories } from "@/data/repositories";
import { RepositoryError } from "@/data/repositories";
import { PanelServicesProvider, type PanelServices } from "@/features/personal-runtime/panel-services";
import { useLocalProfile } from "../../repos/provider";
import type { LocalDb } from "../../db";
import { createBlocksCoupling } from "../../repos/plan";
import { createGoalsCoupling } from "../../repos/capture";
import { composeTaskCoupling } from "../../repos/shared/coupling";
import { makeRepoContext } from "../../repos/shared/context";
import { createLocalTaskLabels, type LocalLabel, type LocalTaskLabels } from "../../repos/tasks/labels-repo";
import {
  createLocalTaskRecurrences,
  type LocalOccurrence,
  type LocalSeries,
  type LocalTaskRecurrences,
} from "../../repos/tasks/recurrence-repo";

type Init = { path?: { id: string }; query?: Record<string, string | undefined>; header?: Record<string, string>; body?: Record<string, unknown> };

const iso = (ms: number) => new Date(ms).toISOString();

/** "If-Match": "3" -> 3 (the panels send the revision they read). */
function ifMatch(init: Init): number | undefined {
  const raw = init.header?.["If-Match"];
  if (raw === undefined) return undefined;
  const value = Number(raw.replace(/"/g, ""));
  if (!Number.isInteger(value)) throw new RepositoryError("invalid", "Bad If-Match");
  return value;
}

const cursorQuery = (init: Init) => ({
  ...(init.query?.limit ? { limit: Number(init.query.limit) } : {}),
  ...(init.query?.cursor ? { cursor: init.query.cursor } : {}),
});

function wireSeries(series: LocalSeries) {
  return {
    id: series.id,
    spaceId: "local",
    createdByUserId: "local",
    masterTaskId: series.masterTaskId,
    previousSeriesId: null,
    definition: series.definition,
    identityTime: series.definition.localTime,
    splitBefore: null,
    gapPolicy: "SKIP_WITH_REASON",
    foldPolicy: "EARLIER",
    shortMonthPolicy: "SKIP",
    leapDayPolicy: "SKIP",
    revision: series.revision,
    createdAt: iso(series.createdAt),
    updatedAt: iso(series.updatedAt),
    scannedThrough: null,
    retiredAt: series.retiredAt,
  };
}

// taskId is the occurrence's own task (independent, stable id): the panel's "Open task" opens it, and completing /
// skipping / cancelling here acts on that task (recurrence-repo.ts act).
function wireOccurrence(item: LocalOccurrence) {
  return { ...item, createdAt: iso(0), updatedAt: iso(0) };
}

/**
 * The recurrence repository of a profile database. Its coupling is the blocks + goals part of the task coupling (NOT the
 * recurrence part): removing or completing an occurrence task moves its plan block in the same transaction.
 */
export function createProfileRecurrences(db: LocalDb): LocalTaskRecurrences {
  const ctx = makeRepoContext();
  const coupling = composeTaskCoupling(createBlocksCoupling(ctx), createGoalsCoupling(ctx));
  return createLocalTaskRecurrences(db, { ...ctx, coupling });
}

function wireLabel(label: LocalLabel) {
  return { id: label.id, name: label.name, color: label.color, archivedAt: label.archivedAt, revision: label.revision, createdAt: label.createdAt, updatedAt: iso(label.updatedAt) };
}

/** Exported for tests: the subset of PersonalGapServices the two panels use, over local repositories. */
export function createPanelServices(parts: { labels: LocalTaskLabels; recurrences: LocalTaskRecurrences; taskExists: (id: string) => Promise<boolean>; taskRevision?: (id: string) => Promise<number | undefined> }) {
  const { labels, recurrences } = parts;
  return {
    labels: {
      getAll: async (init: Init) => {
        const archived = init.query?.archived;
        const page = await labels.list({ ...cursorQuery(init), ...(archived ? { archived: archived === "true" } : {}) });
        return { items: page.items.map(wireLabel), nextCursor: page.nextCursor };
      },
      getById: async (init: Init) => wireLabel(await labels.get(init.path!.id)),
      create: async (init: Init) => wireLabel(await labels.create({ name: String(init.body?.name ?? ""), color: (init.body?.color as string | null | undefined) ?? null })),
      updateById: async (init: Init) => {
        const body = init.body ?? {};
        return wireLabel(
          await labels.update(
            init.path!.id,
            {
              ...(body.name !== undefined ? { name: String(body.name) } : {}),
              ...(body.color !== undefined ? { color: body.color as string | null } : {}),
              ...(body.archived !== undefined ? { archived: Boolean(body.archived) } : {}),
            },
            ifMatch(init),
          ),
        );
      },
      removeById: async (init: Init) => {
        await labels.remove(init.path!.id, ifMatch(init));
      },
    },
    recurrence: {
      getAll: async (init: Init) => {
        const page = await recurrences.list(cursorQuery(init));
        return { items: page.items.map(wireSeries), nextCursor: page.nextCursor };
      },
      getById: async (init: Init) => wireSeries(await recurrences.get(init.path!.id)),
      removeById: async (init: Init) => {
        await recurrences.cancel(init.path!.id, ifMatch(init));
      },
      updateById: async (init: Init) => {
        const body = init.body ?? {};
        if (body.scope !== "ENTIRE_SERIES") throw new RepositoryError("unsupported", "Only the entire series can be edited offline");
        return { series: wireSeries(await recurrences.updateDefinition(init.path!.id, body.definition as never, ifMatch(init))), successor: null, occurrence: null };
      },
      getByIdOccurrences: async (init: Init) => {
        const page = await recurrences.listOccurrences(init.path!.id, cursorQuery(init));
        return { items: page.items.map(wireOccurrence), nextCursor: page.nextCursor };
      },
    },
    occurrences: {
      getById: async (init: Init) => wireOccurrence(await recurrences.getOccurrence(init.path!.id)),
      createByIdComplete: async (init: Init) => wireOccurrence(await recurrences.act(init.path!.id, "complete", ifMatch(init))),
      createByIdSkip: async (init: Init) => wireOccurrence(await recurrences.act(init.path!.id, "skip", ifMatch(init))),
      createByIdCancel: async (init: Init) => wireOccurrence(await recurrences.act(init.path!.id, "cancel", ifMatch(init))),
    },
    // The panel reads the occurrence task's revision before an action: the real stored rev when known (the occurrence
    // actions guard on the occurrence's own revision, which the panel also sends).
    taskRecords: {
      getById: async (init: Init) => {
        const id = init.path!.id;
        const revision = parts.taskRevision ? await parts.taskRevision(id) : (await parts.taskExists(id)) ? 1 : undefined;
        if (revision === undefined) throw new RepositoryError("not-found", "No such task");
        return { id, revision };
      },
    },
  };
}

function useLocalServices(db: LocalDb) {
  return useMemo(
    () =>
      createPanelServices({
        labels: createLocalTaskLabels(db),
        recurrences: createProfileRecurrences(db),
        taskExists: async (id) => (await db.table("tasks").get(id)) !== undefined,
        taskRevision: async (id) => (await db.table("tasks").get(id))?.rev,
      }),
    [db],
  );
}

function Scoped({ db, children }: { db: LocalDb; children: ReactNode }) {
  const base = useRepositories();
  const services = useLocalServices(db);
  // DataProvider reads its value once; this component is remounted per database (key below).
  const value = useMemo<Repositories>(() => ({ ...base, personalGap: services as unknown as Repositories["personalGap"] }), [base, services]);
  return <DataProvider repositories={value}>{children}</DataProvider>;
}

/** Wrap `<LabelsPanel />` and `<RecurrencePanel />` (and nothing else) in this. */
export function LocalTaskPanelsProvider({ children }: { children: ReactNode }) {
  const { db } = useLocalProfile();
  if (!db) return null;
  return (
    <Scoped key={db.name} db={db}>
      {children}
    </Scoped>
  );
}

function PanelServicesScoped({ db, parts, children }: { db: LocalDb; parts: readonly PanelPart[]; children: ReactNode }) {
  const services = useLocalServices(db);
  const value = useMemo(() => Object.fromEntries(parts.map((part) => [part, services[part]])) as unknown as Partial<PanelServices>, [parts, services]);
  return <PanelServicesProvider value={value}>{children}</PanelServicesProvider>;
}

type PanelPart = keyof PanelServices;
const ALL_PARTS: readonly PanelPart[] = ["labels", "recurrence", "occurrences", "taskRecords"];
const RECURRENCE_PARTS: readonly PanelPart[] = ["recurrence", "occurrences"];

/**
 * The panels' services for screens that embed them (task detail page + drawer, task create's label suggestions) WITHOUT
 * a `personalGap` (task detail reads a present one as "live API": child tasks). Only `usePanelServices()` sees it.
 */
export function LocalPanelServicesProvider({ children }: { children: ReactNode }) {
  const { db } = useLocalProfile();
  if (!db) return <>{children}</>;
  return (
    <PanelServicesScoped key={db.name} db={db} parts={ALL_PARTS}>
      {children}
    </PanelServicesScoped>
  );
}

/** Calendar: only the recurrence services; the task revision still comes from the calendar's own `taskRecords`. */
export function LocalRecurrenceServicesProvider({ children }: { children: ReactNode }) {
  const { db } = useLocalProfile();
  if (!db) return <>{children}</>;
  return (
    <PanelServicesScoped key={db.name} db={db} parts={RECURRENCE_PARTS}>
      {children}
    </PanelServicesScoped>
  );
}

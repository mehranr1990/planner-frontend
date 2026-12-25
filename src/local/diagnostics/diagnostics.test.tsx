import "fake-indexeddb/auto";
import Dexie from "dexie";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import en from "@/messages/en/localDiagnostics.json";
import fa from "@/messages/fa/localDiagnostics.json";
import { dropProfile, freshDb, newProfileId, seedAll } from "../backup/test-fixtures";
import type { LocalDb } from "../db/types";
import { buildDiagnostics, browserOf, DiagnosticsPanel, type DiagnosticsEnv } from "./index";

const SECRETS = [
  "SECRET-TITLE-Quarterly-tax",
  "SECRET-NOTE-dear-diary",
  "SECRET-JOURNAL-I-felt-sad",
  "secret.person@example.com",
  "SECRET-TOKEN-Bearer-abc123",
  "SECRET-FILENAME-passport.pdf",
  "SECRET-OPID-0000",
  "SECRET-ENTITY-ID-9999",
  "SECRET-URL-https://x.example/u/SECRET-USER",
  "SECRET-ACCOUNT-REF",
];

const opened: string[] = [];
afterEach(async () => {
  for (const p of opened.splice(0)) await dropProfile(p);
});
async function open(): Promise<LocalDb> {
  const p = newProfileId("diag");
  opened.push(p);
  return freshDb(p);
}

const env: DiagnosticsEnv = {
  now: () => 1_000_000,
  appBuild: "build-abc123",
  appVersion: "1.2.3",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  online: true,
  storage: async () => ({ persisted: true, usage: 1000, quota: 5000, ratio: 0.2, level: "ok" }),
  serviceWorker: { supported: true, registered: true, controlled: true, waiting: false, error: "SECRET-SW-ERROR", activeVersion: "SECRET-SW-VERSION", controllerChanges: 2 },
};

/** Puts a secret into every free-text-ish place the app uses, across table families. */
async function seedSecrets(db: LocalDb) {
  await seedAll(db);
  await db.table("tasks").put({ id: "t-secret", title: SECRETS[0], notes: SECRETS[1], rev: 1, updatedAt: 1 });
  await db.table("notesJournalRecords").put({ id: "j-secret", text: SECRETS[2], mood: SECRETS[2], rev: 1, updatedAt: 1 });
  await db.table("meta").put({ key: "contact", value: { email: SECRETS[3], token: SECRETS[4] } });
  await db.table("drafts").put({ key: "d-secret", value: SECRETS[1], updatedAt: 1 });
  await db.table("localFiles").put({ id: "f-secret", name: SECRETS[5], rev: 1, updatedAt: 1 });
  await db.table("projects").put({ id: "p-secret", name: SECRETS[0], rev: 1, updatedAt: 1 });
  await db.table("outbox").add({
    opId: SECRETS[6],
    entityType: SECRETS[9], // a hostile/unknown entity type must be bucketed, never echoed
    entityId: SECRETS[7],
    op: "update",
    baseRev: 1,
    payload: { title: SECRETS[0], url: SECRETS[8], email: SECRETS[3] },
    status: "pending",
    createdAt: 400_000,
    attempts: 7,
  });
  await db.table("backupJournal").put({
    id: "r-secret",
    kind: "restore",
    startedAt: 999_999_000,
    updatedAt: 999_999_001,
    mode: SECRETS[3],
    state: "needs-recovery",
    touched: ["tasks"],
    batchesDone: 3,
    batchesTotal: 9,
    error: `failed on ${SECRETS[0]}`,
  });
}

/** Every string value of every row of every table (for the "no row string leaks" sweep). */
async function rowStrings(db: LocalDb): Promise<string[]> {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object" && !(v instanceof ArrayBuffer) && !ArrayBuffer.isView(v)) Object.values(v).forEach(walk);
  };
  for (const t of db.tables) walk(await t.toArray());
  return [...out];
}

describe("buildDiagnostics", () => {
  it("counts every table and the outbox correctly", async () => {
    const db = await open();
    await seedSecrets(db);
    const d = await buildDiagnostics(db, { mode: "no-account" }, env);
    for (const t of db.tables) expect(d.tables.rowCounts[t.name], t.name).toBe(await t.count());
    expect(d.tables.count).toBe(db.tables.length);
    expect(d.tables.rowCounts.outbox).toBe(d.outbox.total);
    expect(d.outbox.byStatus.pending).toBe(3);
    expect(d.outbox.byStatus.sending).toBe(1);
    expect(d.outbox.byStatus.failed).toBe(1);
    expect(d.outbox.byEntityType.other).toBe(1);
    expect(d.outbox.byOp.update).toBe(2);
    expect(d.outbox.attempts["7"]).toBeUndefined();
    expect(d.outbox.attempts["5+"]).toBe(1);
    expect(d.outbox.oldestPendingAgeMs).toBe(1_000_000 - 100 - 1); // seedAll op-1 has createdAt 101
    expect(d.restoreJournal).toMatchObject({ entries: 1, latestState: "needs-recovery", latestMode: "other", latestBatchesDone: 3, latestBatchesTotal: 9, latestHadError: true });
    expect(d.schema.backupFormat).toBe(1);
    expect(d.browser).toEqual({ family: "chrome", major: 126 });
    expect(d.storage).toEqual({ available: true, usageBytes: 1000, quotaBytes: 5000, persisted: true });
    expect(d.serviceWorker).toMatchObject({ supported: true, controlled: true, hadError: true, controllerChanges: 2 });
    expect(d.online).toBe(true);
  });

  it("never leaks titles, notes, journal text, emails, tokens, ids or opIds into the JSON", async () => {
    const db = await open();
    await seedSecrets(db);
    const json = JSON.stringify(await buildDiagnostics(db, { mode: "no-account", id: "SECRET-PROFILE-ID" }, env));
    for (const s of SECRETS) expect(json, s).not.toContain(s);
    for (const s of ["SECRET-PROFILE-ID", "SECRET-SW-ERROR", "SECRET-SW-VERSION", "SECRET-META-TOKEN", "SECRET-DRAFT-TEXT", "SECRET-PUSH", "SECRET-CURSOR"]) expect(json, s).not.toContain(s);
    // Sweep: no long string stored in any row (uuids, names, labels) may appear.
    // Fixed vocabulary the output may legitimately repeat: outbox entity types, journal states and the output's own keys.
    const vocabulary = new Set(["finance-transaction", "finance-account", "confirmed", "needs-recovery", "restore"]);
    const strings = (await rowStrings(db)).filter((s) => s.length >= 8 && !vocabulary.has(s));
    expect(strings.length).toBeGreaterThan(20);
    for (const s of strings) expect(json.includes(s), s).toBe(false);
  });

  it("derives counts from the live schema: a table added later is counted without code changes", async () => {
    const db = await open();
    const names = db.tables.map((t) => t.name).sort();
    const d = await buildDiagnostics(db, { mode: "no-account" }, env);
    expect(Object.keys(d.tables.rowCounts).sort()).toEqual(names);

    const extra = new Dexie(`diag-extra-${Date.now()}`);
    extra.version(1).stores({ existing: "id", zzBrandNewTable: "id" });
    await extra.table("zzBrandNewTable").bulkPut([{ id: "a", text: SECRETS[0] }, { id: "b" }]);
    const e = await buildDiagnostics(extra as unknown as LocalDb, { mode: "no-account" }, env);
    expect(e.tables.rowCounts).toEqual({ existing: 0, zzBrandNewTable: 2 });
    expect(JSON.stringify(e)).not.toContain(SECRETS[0]);
    expect(e.outbox.total).toBe(0);
    expect(e.restoreJournal.entries).toBe(0);
    extra.close();
    await Dexie.delete(extra.name);
  });

  it("recognises browser families and never echoes the user agent", () => {
    expect(browserOf("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/121.0.2277.83")).toEqual({ family: "edge", major: 121 });
    expect(browserOf("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15")).toEqual({ family: "safari", major: 17 });
    expect(browserOf("Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/122.0")).toEqual({ family: "firefox", major: 122 });
    expect(browserOf("curl/8")).toEqual({ family: "other", major: null });
  });

  it("degrades gracefully when storage estimate fails or env is minimal", async () => {
    const db = await open();
    const d = await buildDiagnostics(db, { mode: "bogus" as never }, { now: () => 5, storage: async () => Promise.reject(new Error("x 'SECRET-ERR'")) });
    expect(d.storage.available).toBe(false);
    expect(d.profile.mode).toBe("unknown");
    expect(d.app).toEqual({ build: "unknown", version: "unknown" });
    expect(d.online).toBeNull();
    expect(d.serviceWorker).toBeNull();
    expect(JSON.stringify(d)).not.toContain("SECRET-ERR");
  });
});

describe("DiagnosticsPanel", () => {
  it.each([["en", en], ["fa", fa]] as const)("lists what is and is not included and previews the exact JSON (%s)", async (locale, messages) => {
    const db = await open();
    await seedSecrets(db);
    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale={locale} messages={{ LocalDiagnostics: messages }}>
        <DiagnosticsPanel db={db} mode="no-account" env={env} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByText(messages.included.title)).toBeInTheDocument();
    expect(screen.getByText(messages.excluded.title)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: messages.prepare }));
    await waitFor(() => expect(screen.getByRole("button", { name: messages.download })).toBeInTheDocument());
    const pre = document.querySelector("pre")!;
    const parsed = JSON.parse(pre.textContent!);
    expect(parsed.kind).toBe("planexa-diagnostics");
    for (const s of SECRETS) expect(pre.textContent).not.toContain(s);
  });
});

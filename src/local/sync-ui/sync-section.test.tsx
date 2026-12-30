import "fake-indexeddb/auto";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { openLocalDb } from "../db";
import type { CycleReport, SyncEngine, SyncPreview } from "../sync/engine";
import type { RecoverResult } from "../sync/recover";
import type { RecoveryRow } from "../sync/types";
import { createSyncContext, type SyncContextValue } from "./context";
import { SyncSettingsSection, useSyncOverview } from "./sync-section";
import type { EngineStatus } from "./view";

const account = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../account/provider", () => ({ useLocalAccount: () => account.value, useOptionalLocalAccount: () => account.value }));
vi.mock("../account/sign-in", () => ({ startLocalSignIn: vi.fn() }));

const signedIn = { session: "signed-in", userId: "u1", label: "Sara", mismatch: false, switchToAccount: vi.fn() };
const preview: SyncPreview = { accountId: "u1", action: "upload", localOnly: { TASK: 2, WEEKLY_PLAN: 1 }, cloudOnly: {}, matched: {}, differing: {}, unsupportedCloud: { SETTINGS: 1 }, onlyOnThisDevice: { focusDay: 3 } };
const linked: EngineStatus = { link: { accountId: "u1", status: "linked" }, held: [], refused: [], conflicts: 0, waiting: [], keptLocal: [] };

let count = 0;
async function setup(options: { status?: EngineStatus; recovery?: RecoveryRow[]; report?: Partial<CycleReport> } = {}) {
  const db = await openLocalDb(`sync-ui-${++count}`);
  let status: EngineStatus = options.status ?? { ...linked, link: null };
  const link = (value: "linked" | "off") => db.table("syncState").put({ key: "link", accountId: "u1", status: value, watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
  if (status.link) await link("linked");
  const engine = {
    status: vi.fn(async () => status),
    listRecovery: vi.fn(async () => options.recovery ?? []),
    runOnce: vi.fn(async (): Promise<CycleReport> => ({ state: "synced", applied: 0, pushed: 0, ...options.report })),
    preview: vi.fn(async () => preview),
    enable: vi.fn(async () => {
      status = linked;
      await link("linked");
    }),
    disable: vi.fn(async () => {
      status = { ...linked, link: { accountId: "u1", status: "off" } };
      await link("off");
    }),
    resolve: vi.fn(async () => undefined),
    shareAgain: vi.fn(async () => undefined),
    leaveHere: vi.fn(async () => undefined),
    recoverAsNew: vi.fn(async (): Promise<RecoverResult> => ({ ok: false, reason: "parent" })),
  };
  const sync = createSyncContext(db, "acct-test", engine as unknown as SyncEngine);
  sync.runner.start();
  return { sync, engine, db };
}

function Harness({ sync }: { sync: SyncContextValue }) {
  return <SyncSettingsSection sync={sync} overview={useSyncOverview(sync)} />;
}
const statusLine = () => document.querySelector("[data-sync-status]")?.getAttribute("data-sync-status");

describe("Sync settings", () => {
  beforeEach(() => void (account.value = signedIn));

  it("offers only sign-in when signed out, and asks the engine for nothing", async () => {
    account.value = { session: "signed-out", mismatch: false };
    const { sync, engine } = await setup();
    renderWithProviders(<Harness sync={sync} />);
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review what will sync" })).not.toBeInTheDocument();
    expect(engine.preview).not.toHaveBeenCalled();
    expect(engine.runOnce).not.toHaveBeenCalled();
  });

  it("never offers to link another account's data", async () => {
    account.value = { ...signedIn, mismatch: true, openAccountRef: "u0" };
    const { sync } = await setup();
    renderWithProviders(<Harness sync={sync} />);
    expect(await screen.findByRole("button", { name: "Open this account's data" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review what will sync" })).not.toBeInTheDocument();
  });

  it("turns on only after a preview and an explicit agreement that names the Saturday change", async () => {
    const user = userEvent.setup();
    const { sync, engine } = await setup();
    renderWithProviders(<Harness sync={sync} />);
    await user.click(await screen.findByRole("button", { name: "Review what will sync" }));
    expect(engine.enable).not.toHaveBeenCalled();
    expect(await screen.findByText("Tasks: 2")).toBeInTheDocument();
    expect(screen.getByText("Account settings: 1")).toBeInTheDocument();
    expect(screen.getByText("Focus day summaries: 3")).toBeInTheDocument();
    expect(screen.getByText(/first day of week will be set to Saturday, matching this device/)).toBeInTheDocument();
    const turnOn = screen.getByRole("button", { name: "Turn on Sync" });
    expect(turnOn).toBeDisabled();
    await user.click(screen.getByRole("checkbox"));
    await user.click(turnOn);
    expect(engine.enable).toHaveBeenCalledWith({ accountId: "u1", confirm: "upload" });
    await waitFor(() => expect(statusLine()).toBe("synced"));
    expect(engine.runOnce).toHaveBeenCalled();
  });

  it("shows the new preview when the data changed before consent", async () => {
    const user = userEvent.setup();
    const { sync, engine } = await setup();
    engine.enable.mockRejectedValueOnce(new Error("SYNC_PREVIEW_CHANGED:merge"));
    renderWithProviders(<Harness sync={sync} />);
    await user.click(await screen.findByRole("button", { name: "Review what will sync" }));
    await user.click(await screen.findByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Turn on Sync" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The data changed since the preview");
    expect(engine.preview).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("lists what is not synced with a reason and resolves it, never claiming synced", async () => {
    const user = userEvent.setup();
    const entry = (id: string, kind: RecoveryRow["kind"], extra: Partial<RecoveryRow>): RecoveryRow => ({ id, recordKey: `TASK|${id}`, kind, type: "TASK", localId: id, at: 1, local: { title: "Mine" }, remote: { title: "Theirs" }, base: null, ...extra });
    const { sync, engine } = await setup({
      status: { ...linked, conflicts: 1, keptLocal: ["TASK|k"], waiting: [{ record: "TASK|w", reason: "A timer entry cannot be changed by Sync." }], held: [{ record: "TASK|h", code: "ACCOUNT_SUSPENDED" }] },
      recovery: [entry("c", "conflict", {}), entry("r", "refused", { code: "PAYLOAD_TOO_LARGE" }), entry("d", "deleted-elsewhere", {})],
    });
    renderWithProviders(<Harness sync={sync} />);
    await waitFor(() => expect(statusLine()).toBe("attention"));
    for (const reason of ["A timer entry cannot be changed by Sync.", "The account is suspended.", "The item is too large to send."]) expect(screen.getByText(reason)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(engine.resolve).toHaveBeenLastCalledWith("c", "mine");
    await user.click(screen.getByRole("button", { name: "Take cloud" }));
    expect(engine.resolve).toHaveBeenLastCalledWith("c", "theirs");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(engine.resolve).toHaveBeenLastCalledWith("r", "mine");
    await user.click(screen.getByRole("button", { name: "Keep only on this device" }));
    expect(engine.resolve).toHaveBeenLastCalledWith("r", "theirs");
    await user.click(screen.getByRole("button", { name: "Share again" }));
    expect(engine.shareAgain).toHaveBeenCalledWith("TASK|k");
    // A set-aside copy is removed only after a confirmation.
    engine.resolve.mockClear();
    await user.click(screen.getByRole("button", { name: "Remove copy" }));
    expect(engine.resolve).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove copy" }));
    await waitFor(() => expect(engine.resolve).toHaveBeenCalledWith("d", "theirs"));
  });

  it("asks about each old paid mark: record its expense, or keep it here", async () => {
    const user = userEvent.setup();
    const key = "FINANCE_TRANSACTION|server-id";
    const { sync, engine, db } = await setup({ status: { ...linked, waiting: [{ record: key, reason: "bill-mark-only" }] } });
    const repeat = { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null };
    const bill = { name: "Rent", amount: "700", currency: "IRR", dueDay: "2026-10-01", repeat, archived: false, effectiveFrom: "2026-10-01" };
    await db.table("financeBills").put({ id: "b", kind: "expense", revision: 1, rev: 1, updatedAt: 1, ...bill });
    await db.table("financeBillVersions").put({ id: "b:1", billId: "b", seq: 1, current: true, ...bill });
    await db.table("financeBillPayments").put({ id: "b:2026-10-01", billId: "b", key: "2026-10-01", paidAt: Date.parse("2026-10-01T09:00:00Z"), rev: 1, updatedAt: 1 });
    await db.table("syncRecords").put({ key, localKey: "FINANCE_TRANSACTION|b:2026-10-01", type: "FINANCE_TRANSACTION", id: "server-id", localId: "b:2026-10-01", scope: "", rev: 0, base: null, baseData: null, deleted: false, gen: 0, planned: 0, waiting: "bill-mark-only" });
    renderWithProviders(<Harness sync={sync} />);
    await user.click(await screen.findByRole("button", { name: "Keep only on this device" }));
    expect(engine.leaveHere).toHaveBeenCalledWith(key);
    await user.click(screen.getByRole("button", { name: "Record the expense" }));
    expect(screen.getByText(/counted twice/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Record the expense" }));
    await waitFor(async () => expect(await db.table("financeTransactions").toArray()).toEqual([expect.objectContaining({ title: "Rent", amountRial: "700.00", day: "2026-10-01" })]));
  });

  it("does not tell people that changes Sync now carries stay on the device", async () => {
    const { sync } = await setup({ status: { ...linked } });
    renderWithProviders(<Harness sync={sync} />);
    await waitFor(() => expect(statusLine()).toBe("synced"));
    expect(screen.queryByText(/not synced yet/i)).not.toBeInTheDocument();
  });

  it("shows no 'last fully synced' while something is kept local", async () => {
    const { sync, engine } = await setup({ status: { ...linked, keptLocal: ["TASK|k"] } });
    renderWithProviders(<Harness sync={sync} />);
    await waitFor(() => expect(statusLine()).toBe("attention"));
    expect(engine.runOnce).toHaveBeenCalled();
    expect(sync.runner.getState().lastSyncedAt).not.toBeNull();
    expect(screen.queryByText(/Last fully synced/)).not.toBeInTheDocument();
  });

  it("offers Recover as new only where it is possible, and says why elsewhere", async () => {
    const user = userEvent.setup();
    const entry = (id: string, type: string, extra: Partial<RecoveryRow> = {}): RecoveryRow => ({ id, recordKey: `${type}|${id}`, kind: "deleted-elsewhere", type, localId: id, at: 1, local: { title: "Mine" }, remote: null, base: null, ...extra });
    const { sync, engine } = await setup({
      status: linked,
      recovery: [entry("t", "TASK"), entry("m", "FINANCE_TRANSACTION"), entry("done", "TASK", { recoveredAs: { type: "TASK", localId: "n", at: 2, dropped: ["repeat"] } })],
    });
    renderWithProviders(<Harness sync={sync} />, { preferences: { locale: "fa", direction: "rtl" } });
    await waitFor(() => expect(statusLine()).toBe("attention"));
    expect(screen.getByText(/رکوردهای مالی دوباره ساخته نمی‌شوند/)).toBeInTheDocument();
    expect(screen.getByText(/به‌عنوان مورد تازه بازیابی شد.*برنگشت: تکرار/)).toBeInTheDocument();
    // One button: not for money, not for a copy already used.
    await user.click(screen.getByRole("button", { name: "بازیابی به‌عنوان مورد تازه" }));
    expect(engine.recoverAsNew).toHaveBeenCalledWith("t");
    expect(await screen.findByRole("alert")).toHaveTextContent("اول همان را بازیابی کنید");
  });

  it("turns off after a confirmation and keeps to Persian without raw English reasons", async () => {
    const user = userEvent.setup();
    const { sync, engine } = await setup({ status: { ...linked, waiting: [{ record: "TASK|w", reason: "Some new English reason" }] } });
    renderWithProviders(<Harness sync={sync} />, { preferences: { locale: "fa", direction: "rtl" } });
    await waitFor(() => expect(statusLine()).toBe("attention"));
    expect(screen.queryByText(/English reason/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "خاموش کردن همگام‌سازی" }));
    expect(engine.disable).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "خاموش کردن همگام‌سازی" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "بررسی آنچه همگام می‌شود" })).toBeInTheDocument());
    expect(engine.disable).toHaveBeenCalledTimes(1);
  });
});

import "fake-indexeddb/auto";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en/localDevice.json";
import fa from "@/messages/fa/localDevice.json";
import { LocalStorageError, openLocalDb } from "../db";
import type { LocalDb } from "../db/types";
import type { BackupApi, InspectionView, PlanView } from "./backup-api";
import { BackupRestorePanel } from "./backup-restore-panel";
import { DEVICE_FLAG_KEYS } from "./device-flags";
import { AccountSuggestion, FirstUseNotice } from "./notices";
import { RemoveDeviceData } from "./remove-device-data";
import { StoragePanel } from "./storage-panel";
import { SyncStatusStrip } from "./sync-status-strip";

const renderIntl = (ui: ReactElement, locale: "en" | "fa" = "en") =>
  render(
    <NextIntlClientProvider locale={locale} messages={{ LocalDevice: locale === "en" ? en : fa }}>
      {ui}
    </NextIntlClientProvider>,
  );

let n = 0;
const openDb = () => openLocalDb(`acct-device-${++n}`);

describe("FirstUseNotice / AccountSuggestion dismissal", () => {
  it("shows the notice, hides it on dismiss, and stays hidden after a remount (persisted in profile meta)", async () => {
    const db = await openDb();
    const user = userEvent.setup();
    const first = renderIntl(<FirstUseNotice db={db} />);
    expect(await screen.findByText(/stays on this device/i)).toBeInTheDocument();
    expect(screen.getByText(/not encrypted/i)).toBeInTheDocument();
    expect(screen.getByText(/does not guarantee/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /dismiss the notice/i }));
    expect(screen.queryByText(/stays on this device/i)).not.toBeInTheDocument();
    await waitFor(async () => expect((await db.meta.get(DEVICE_FLAG_KEYS.firstUseNotice))?.value).toEqual(expect.any(Number)));
    first.unmount();

    renderIntl(<FirstUseNotice db={db} />);
    // Give the stored flag time to load: it must not flash the notice.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/stays on this device/i)).not.toBeInTheDocument();
  });

  it("another profile still shows the notice", async () => {
    const a = await openDb();
    await a.meta.put({ key: DEVICE_FLAG_KEYS.firstUseNotice, value: 1 });
    const b = await openDb();
    renderIntl(<FirstUseNotice db={b} />);
    expect(await screen.findByText(/stays on this device/i)).toBeInTheDocument();
  });

  it("account suggestion promises no upload, offers no Sync, opens via callback and dismisses for good", async () => {
    const db = await openDb();
    const open = vi.fn();
    const user = userEvent.setup();
    renderIntl(<AccountSuggestion db={db} onOpenAccount={open} />);
    expect(await screen.findByText(/does not upload anything/i)).toBeInTheDocument();
    expect(screen.getByText(/nothing is uploaded until you turn it on/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sync/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /create an account or sign in/i }));
    expect(open).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /dismiss the account suggestion/i }));
    expect(screen.queryByText(/does not upload anything/i)).not.toBeInTheDocument();
    await waitFor(async () => expect((await db.meta.get(DEVICE_FLAG_KEYS.accountSuggestion))?.value).toBeDefined());
  });

  it("renders in Persian too", async () => {
    const db = await openDb();
    renderIntl(<FirstUseNotice db={db} />, "fa");
    expect(await screen.findByText(fa.notice.title)).toBeInTheDocument();
  });
});

describe("StoragePanel", () => {
  const status = { persisted: false, usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024, ratio: 0.5, level: "ok" as const };
  const mk = (granted: boolean, supported: boolean) => ({
    getStorageStatus: vi.fn(async () => status),
    requestPersistence: vi.fn(async () => granted),
    persistSupported: () => supported,
  });

  it("shows usage and an honest message when the browser refuses", async () => {
    const deps = mk(false, true);
    const user = userEvent.setup();
    renderIntl(<StoragePanel deps={deps} />);
    expect(await screen.findByText(/not protected/i)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    await user.click(screen.getByRole("button", { name: /keep my data/i }));
    expect(await screen.findByText(/did not agree/i)).toBeInTheDocument();
    expect(deps.requestPersistence).toHaveBeenCalledTimes(1);
  });

  it("says so when persistence is unsupported, and when granted", async () => {
    const user = userEvent.setup();
    const a = renderIntl(<StoragePanel deps={mk(false, false)} />);
    await user.click(await screen.findByRole("button", { name: /keep my data/i }));
    expect(await screen.findByText(/cannot protect data/i)).toBeInTheDocument();
    a.unmount();
    renderIntl(<StoragePanel deps={mk(true, true)} />);
    await user.click(await screen.findByRole("button", { name: /keep my data/i }));
    expect(await screen.findByText(/browser will keep this data/i)).toBeInTheDocument();
  });

  it("names what could not be saved and why, from a LocalStorageError kind", async () => {
    renderIntl(<StoragePanel deps={mk(true, true)} saveError={new LocalStorageError("quota", "full")} saveErrorWhat="The photo (4.2 MB)" />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/The photo \(4\.2 MB\) could not be saved/)).toBeInTheDocument();
    expect(within(alert).getByText(/storage is full/i)).toBeInTheDocument();
  });

  it("warns at low space but never blocks", async () => {
    const deps = { ...mk(true, true), getStorageStatus: vi.fn(async () => ({ ...status, ratio: 0.97, level: "critical" as const })) };
    renderIntl(<StoragePanel deps={deps} />);
    expect(await screen.findByText(/almost full/i)).toBeInTheDocument();
  });
});

describe("RemoveDeviceData", () => {
  let db: LocalDb;
  beforeEach(async () => {
    db = await openDb();
  });
  const deps = (count: number | Error) => ({
    countPending: vi.fn(async () => {
      if (count instanceof Error) throw count;
      return count;
    }),
    removeProfileData: vi.fn(async () => undefined),
  });

  it("shows the unsynced count and gates the delete on the typed word AND the checkbox", async () => {
    const d = deps(3);
    const removed = vi.fn();
    const user = userEvent.setup();
    renderIntl(<RemoveDeviceData db={db} profileId="device" deps={d} onRemoved={removed} />);
    expect(d.removeProfileData).not.toHaveBeenCalled(); // nothing happens on render
    await user.click(screen.getByRole("button", { name: /remove this device’s data/i }));
    expect(await screen.findByText(/3 changes exist only on this device/i)).toBeInTheDocument();

    const action = screen.getByRole("button", { name: /delete data on this device/i });
    expect(action).toBeDisabled();
    const box = screen.getByLabelText(/type the word/i);
    await user.type(box, "DELET");
    expect(action).toBeDisabled();
    await user.type(box, "E");
    expect(action).toBeDisabled(); // phrase right, checkbox missing
    await user.click(screen.getByRole("checkbox"));
    expect(action).toBeEnabled();
    await user.clear(box);
    expect(action).toBeDisabled();
    await user.type(box, "delete");
    await user.click(action);
    await waitFor(() => expect(d.removeProfileData).toHaveBeenCalledWith("device"));
    expect(removed).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/was removed/i)).toBeInTheDocument();
  });

  it("an unreadable count is shown as a warning, not as zero", async () => {
    const user = userEvent.setup();
    renderIntl(<RemoveDeviceData db={db} profileId="device" deps={deps(new Error("x"))} />);
    await user.click(screen.getByRole("button", { name: /remove this device’s data/i }));
    expect(await screen.findByText(/could not be read/i)).toBeInTheDocument();
    expect(screen.queryByText(/no unsynced changes/i)).not.toBeInTheDocument();
  });

  it("offers Backup first through the injected API and downloads the file", async () => {
    const created = vi.fn(async () => ({ blob: new Blob(["x"]), filename: "b.planexa-backup", summary: { counts: [], fileCount: 0, fileBytes: 0, missing: [] } }));
    const api = fakeApi({ createBackup: created });
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const user = userEvent.setup();
    renderIntl(<RemoveDeviceData db={db} profileId="device" deps={deps(0)} backupApi={api} />);
    await user.click(screen.getByRole("button", { name: /remove this device’s data/i }));
    await user.click(await screen.findByRole("button", { name: /back up first/i }));
    expect(await screen.findByText(/backup created and downloaded/i)).toBeInTheDocument();
    expect(created).toHaveBeenCalledTimes(1);
  });

  it("reports a failed removal and keeps the flow open", async () => {
    const d = deps(0);
    d.removeProfileData.mockRejectedValueOnce(new LocalStorageError("blocked-version", "blocked"));
    const user = userEvent.setup();
    renderIntl(<RemoveDeviceData db={db} profileId="device" deps={d} />);
    await user.click(screen.getByRole("button", { name: /remove this device’s data/i }));
    await user.type(await screen.findByLabelText(/type the word/i), "DELETE");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: /delete data on this device/i }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/could not be removed/i)).toBeInTheDocument();
    expect(within(alert).getByText(/another open tab/i)).toBeInTheDocument();
  });
});

const okInspection: Extract<InspectionView, { ok: true }> = { ok: true, handle: "h", createdAt: Date.UTC(2026, 11, 1), itemCount: 12, fileCount: 2, bytes: 2048 };
const planOf = (mode: PlanView["mode"], extra: Partial<PlanView> = {}): PlanView => ({
  handle: "h",
  mode,
  willAdd: 10,
  willMerge: 1,
  willSkip: 1,
  collisions: 2,
  conflicts: 0,
  snapshot: true,
  ...extra,
});

function fakeApi(over: Partial<BackupApi> = {}): BackupApi {
  return {
    supportedModes: ["empty", "merge", "import-new", "replace"],
    createBackup: vi.fn(async () => ({
      blob: new Blob(["data"]),
      filename: "planexa.planexa-backup",
      summary: { counts: [{ label: "Tasks", count: 5 }], fileCount: 1, fileBytes: 1024, unsyncedCount: 2, missing: ["1 file is not on this device"] },
    })),
    inspect: vi.fn(async () => okInspection),
    plan: vi.fn(async (_i, mode) => planOf(mode)),
    execute: vi.fn(async (_p, o) => {
      o.onProgress?.({ done: 1, total: 2 });
      return { ok: true, added: 10, merged: 1, skipped: 1, conflicts: 0 };
    }),
    getRestoreState: vi.fn(async () => ({ interrupted: false })),
    recoverInterrupted: vi.fn(async () => ({ ok: true, added: 0, merged: 0, skipped: 0, conflicts: 0 })),
    ...over,
  };
}

describe("BackupRestorePanel", () => {
  const file = () => new File(["x"], "b.planexa-backup");

  it("creates a backup, warns it is unencrypted, lists contents and what is missing, and downloads", async () => {
    const api = fakeApi();
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    expect(screen.getByText(/not encrypted/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create backup" }));
    expect(await screen.findByText(/Tasks: 5/)).toBeInTheDocument();
    expect(screen.getByText(/Changes not yet synced: 2/)).toBeInTheDocument();
    expect(screen.getByText(/1 file is not on this device/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /download backup file/i }));
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it("warns about a very large backup", async () => {
    const big = { size: 200 * 1024 * 1024 } as Blob;
    const api = fakeApi({ createBackup: vi.fn(async () => ({ blob: big, filename: "x", summary: { counts: [], fileCount: 0, fileBytes: 0, missing: [] } })) });
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.click(screen.getByRole("button", { name: "Create backup" }));
    expect(await screen.findByText(/this file is large/i)).toBeInTheDocument();
  });

  it.each([
    ["corrupt", /damaged/i],
    ["newer", /newer version/i],
    ["incomplete", /incomplete/i],
  ] as const)("shows a clear error for a %s file and changes nothing", async (kind, text) => {
    const api = fakeApi({ inspect: vi.fn(async () => ({ ok: false as const, kind })) });
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.upload(screen.getByLabelText(/choose a backup file/i), file());
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(text)).toBeInTheDocument();
    expect(within(alert).getByText(/nothing was changed/i)).toBeInTheDocument();
    expect(api.plan).not.toHaveBeenCalled();
    expect(api.execute).not.toHaveBeenCalled();
  });

  it("walks validation -> mode -> dry-run preview -> restore -> result; no write before the click", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.upload(screen.getByLabelText(/choose a backup file/i), file());
    expect(await screen.findByText(/12 items, 2 files/)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /merge with what is here/i }));
    expect(await screen.findByText(/nothing has been changed yet/i)).toBeInTheDocument();
    expect(screen.getByText(/To add: 10/)).toBeInTheDocument();
    expect(screen.getByText(/safety copy/i)).toBeInTheDocument();
    expect(api.plan).toHaveBeenCalledWith(okInspection, "merge");
    expect(api.execute).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /restore now/i }));
    expect(await screen.findByText(/Added 10, merged 1, skipped 1/)).toBeInTheDocument();
    expect(api.execute).toHaveBeenCalledTimes(1);
  });

  it("replace is destructive: it needs the typed word before Restore runs", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.upload(screen.getByLabelText(/choose a backup file/i), file());
    await user.click(await screen.findByRole("radio", { name: /replace everything here/i }));
    const run = await screen.findByRole("button", { name: /restore now/i });
    expect(run).toBeDisabled();
    await user.type(screen.getByLabelText(/type the word/i), "REPLAC");
    expect(run).toBeDisabled();
    await user.type(screen.getByLabelText(/type the word/i), "E");
    expect(run).toBeEnabled();
    expect(api.execute).not.toHaveBeenCalled();
    await user.click(run);
    await waitFor(() => expect(api.execute).toHaveBeenCalledTimes(1));
  });

  it("offers no destructive mode when the API does not expose it", async () => {
    const api = fakeApi({ supportedModes: ["empty", "merge", "import-new"] });
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.upload(screen.getByLabelText(/choose a backup file/i), file());
    await screen.findByRole("radio", { name: /merge with what is here/i });
    expect(screen.queryByRole("radio", { name: /replace/i })).not.toBeInTheDocument();
  });

  it("shows a blocked plan without a restore button", async () => {
    const api = fakeApi({ plan: vi.fn(async (_i, mode) => planOf(mode, { blockedReason: "the profile is not empty" })) });
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.upload(screen.getByLabelText(/choose a backup file/i), file());
    await user.click(await screen.findByRole("radio", { name: /into an empty profile/i }));
    expect(await screen.findByText(/the profile is not empty/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /restore now/i })).not.toBeInTheDocument();
  });

  it("a failed restore names the reason and says the earlier data was kept", async () => {
    const api = fakeApi({ execute: vi.fn(async () => ({ ok: false, added: 0, merged: 0, skipped: 0, conflicts: 0, rolledBack: true, error: new LocalStorageError("quota", "full") })) });
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    await user.upload(screen.getByLabelText(/choose a backup file/i), file());
    await user.click(await screen.findByRole("radio", { name: /import as new items/i }));
    await user.click(await screen.findByRole("button", { name: /restore now/i }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/did not finish/i)).toBeInTheDocument();
    expect(within(alert).getByText(/storage is full/i)).toBeInTheDocument();
    expect(screen.getByText(/earlier data was kept/i)).toBeInTheDocument();
  });

  it("shows the interrupted-restore banner and recovers on request", async () => {
    const api = fakeApi({ getRestoreState: vi.fn(async () => ({ interrupted: true })) });
    const user = userEvent.setup();
    renderIntl(<BackupRestorePanel api={api} />);
    expect(await screen.findByText(/restore was interrupted/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /fix it now/i }));
    expect(await screen.findByText(/consistent again/i)).toBeInTheDocument();
    expect(api.recoverInterrupted).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/restore was interrupted/i)).not.toBeInTheDocument();
  });
});

describe("SyncStatusStrip", () => {
  const base = { localSave: { state: "saved" } as const, offline: { supported: true, state: "ready" as const }, dataOpen: true, unsyncedCount: 4 };

  it("keeps the three statuses separate and never claims syncing", () => {
    renderIntl(<SyncStatusStrip mode="account-sync-on" {...base} />);
    expect(screen.getByText("Saved on this device", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByText("Cloud sync", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByText("Offline readiness", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByText(/Sync is not available in this version/)).toBeInTheDocument();
    expect(screen.getByText(/Changes not synced: 4/)).toBeInTheDocument();
    expect(screen.queryByText(/syncing/i)).not.toBeInTheDocument();
  });

  it("is mode aware and shows a local save failure and preparing offline state", () => {
    renderIntl(<SyncStatusStrip mode="no-account" {...base} localSave={{ state: "error", reason: "storage full" }} offline={{ supported: true, state: "preparing" }} />);
    expect(screen.getByText(/No account/)).toBeInTheDocument();
    expect(screen.getByText(/Not saved: storage full/)).toBeInTheDocument();
    expect(screen.getByText(/Preparing/)).toBeInTheDocument();
  });

  it("does not call offline ready when the data is not open", () => {
    renderIntl(<SyncStatusStrip mode="account-sync-off" {...base} dataOpen={false} unsyncedCount={null} />);
    expect(screen.getByText(/local data is not open yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Changes not synced/)).not.toBeInTheDocument();
  });
});

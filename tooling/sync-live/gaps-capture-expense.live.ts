/* Coverage gap: an expense made from a capture keeps the link (FINANCE_TX_FROM_CAPTURE). */
import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock } from "@/data/clock";
import { wavBlob } from "@/local/files/voice/wav";
import { createVoiceStore } from "@/local/files/voice/voice-store";
import { captureWithVoice } from "@/local/repos/capture/voice-link";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createAccount, createDevice, type Device } from "./device";

enableRealPlannerClock(); // as the local app does at boot
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gap = (device: Device) => createLocalFinancePersonalGap(device.db, makeRepoContext()).finance as any;
const header = () => ({ "Idempotency-Key": crypto.randomUUID() });

const all = async (device: Device, name: string) => (await device.db.table(name).toArray()) as Record<string, unknown>[];
const money = async (device: Device) =>
  [...(await all(device, "financeTransactions")), ...(await all(device, "financeLedger"))].map((row) => {
    const { rev: _rev, updatedAt: _u, createdAt: _c, idem: _i, ...rest } = row;
    return rest;
  });

async function captureToExpense(device: Device, synced: boolean) {
  const bank = await gap(device).createAccounts({ header: header(), body: { name: "Bank", currency: "IRR", opening: { amount: "1000", direction: "IN", timezone: "Asia/Tehran", occurredAt: new Date(Date.now() - 86_400_000).toISOString() } } });
  const item = await device.repos.inbox.capture({ text: "Taxi 50" });
  if (synced) expect((await device.run()).state).toBe("synced");
  const stored = (await device.db.table("captureInbox").get(item.id)) as { rev: number };
  await gap(device).createTransactionsFromCapture({
    header: header(),
    body: { captureId: item.id, captureRevision: stored.rev, expense: { type: "EXPENSE", accountId: bank.id, amount: "50", occurredAt: new Date().toISOString(), timezone: "Asia/Tehran" } },
  });
  return item.id;
}

const expenses = async (device: Device) => (await money(device)).filter((row) => row.sourceCaptureId);

async function check(a: Device, account: Awaited<ReturnType<typeof createAccount>>, captureId: string) {
  const b = await createDevice(account);
  await b.turnOn();
  expect((await b.run()).state).toBe("synced");
  expect(await expenses(a)).toHaveLength(1);
  expect(await expenses(b)).toEqual(await expenses(a));
  expect(((await b.db.table("captureInbox").get(captureId)) as { state: string }).state).toBe("processed");
  expect(await money(b)).toHaveLength((await money(a)).length);
  expect((await a.engine.status()).waiting).toEqual([]);
}

describe("expense from a capture", () => {
  for (const [name, turnedOn, synced, fault] of [
    ["first upload of one made before Sync", false, false, "none"],
    ["capture and expense both new", true, false, "none"],
    ["capture already in the cloud", true, true, "none"],
    ["response lost", true, true, "drop-push-response"],
  ] as const) {
    it(name, async () => {
      const account = await createAccount();
      const a = await createDevice(account);
      if (turnedOn) {
        await a.turnOn();
        await a.run();
      }
      const captureId = await captureToExpense(a, synced);
      if (!turnedOn) await a.turnOn();
      a.state.fault = fault;
      let report = await a.run();
      for (let i = 0; i < 3 && report.state !== "synced"; i++) report = await a.run();
      expect(report.state).toBe("synced");
      await check(a, account, captureId);
      expect(a.pushes.join("")).toContain("FINANCE_TX_FROM_CAPTURE");
    });
  }

  it("an expense of a voice capture whose recording can not upload is posted anyway", async () => {
    const account = await createAccount();
    const a = await createDevice(account); // no file transport: the recording never uploads
    await a.turnOn();
    await a.run();
    const voice = await createVoiceStore(a.db, makeRepoContext()).save({ blob: wavBlob(new Int16Array(1600).fill(1000), 16000), durationMs: 100, sampleRate: 16000 });
    const item = await captureWithVoice(a.db, makeRepoContext(), { voiceCaptureId: voice.id, text: "taxi 50" });
    const bank = await gap(a).createAccounts({ header: header(), body: { name: "Bank", currency: "IRR" } });
    const stored = (await a.db.table("captureInbox").get(item.id)) as { rev: number };
    await gap(a).createTransactionsFromCapture({
      header: header(),
      body: { captureId: item.id, captureRevision: stored.rev, expense: { type: "EXPENSE", accountId: bank.id, amount: "50", occurredAt: new Date().toISOString(), timezone: "Asia/Tehran" } },
    });
    for (let i = 0; i < 3; i++) await a.run();
    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    expect(await money(b)).toHaveLength(1);
  });
});

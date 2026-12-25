// suite7 section: Focus LEGACY ADOPTION panel (src/local/routes/screens/focus-legacy-panel.tsx, src/local/repos/focus/legacy.ts + adoption-registry.ts).
// Offline, production build, real screen. Legacy data is seeded the way the pre-local online store wrote it: BARE keys (mp-focus-pending-entries) and
// ACCOUNT-SCOPED keys (mp-focus-pending-entries:<userId>). Every cycle is seeded with attempts:1 (a failed, never-auto-sent entry), so the Focus screen's
// mount flush cannot turn it into a timeEntry + outbox row behind the test's back: what is asserted is the adoption itself.
// Source facts used: Adopt/Import/Remove/Discard are each behind a ConfirmDialog (alertdialog, buttons "Cancel" / "Confirm"); adopt writes focusPending + a
// focusMeta marker `legacy-adopted:<batchId>` through writeFocus WITHOUT any outbox op; the batch is claimed in the DEVICE registry (planexa-local-registry,
// meta rows `focus-adoption:<batchId>`); localStorage keys are NOT removed by adopt/import (only by Discard / Remove old copy).
// Limit (honest): no running-session fixture (a stored running session is run by the timer and would turn into time entries); counts text "and a running session" is not asserted.
import { U, TZ, step, open, waitShell, readDb, setActiveAccount, accountProfileId, dbNameOf, readDbIfExists, tehranDay, outboxSince, leaks, sleep } from "./lib.mjs";

export default async function run(env) {
  const { page, logs } = env;
  const OWNER = "fl-owner"; // has a profile on this device (created in FL0): its scoped keys are "this-profile" for it, "another account" elsewhere
  const GHOST = "fl-ghost"; // no profile anywhere: its scoped keys are ownerless
  const GHOST2 = "fl-ghost2";
  const PK = "mp-focus-pending-entries";
  const SK = "mp-focus-session";
  const REG = "planexa-local-registry";
  const baseEnd = Date.now() - 3600000;
  const E = (opId, n) => ({ opId, day: tehranDay(baseEnd + n * 60000), endAt: baseEnd + n * 60000, ms: 1500000, timezone: TZ, cycle: n + 1, attempts: 1, durable: true });
  const bare = [E("fl-bare-1", 1), E("fl-bare-2", 2)];
  const ghost = [E("fl-ghost-1", 3), E("fl-ghost-2", 4), E("fl-ghost-3", 5)];
  const owner = [E("fl-owner-1", 6), E("fl-owner-2", 7)];
  const bare2 = [E("fl-bare2-1", 8), E("fl-bare2-2", 9)];
  const ghost2 = [E("fl-ghost2-1", 10)];
  const ids = (l) => l.map((x) => x.opId);
  const sameFields = (row, seed) => !!row && Object.keys(seed).every((k) => JSON.stringify(row[k]) === JSON.stringify(seed[k]));

  const setKey = (k, list) => page.evaluate(([key, l]) => localStorage.setItem(key, JSON.stringify(l)), [k, list]);
  const keys = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("mp-focus-")).sort().map((k) => [k, localStorage.getItem(k)])));
  const clearKeys = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("mp-focus-")).forEach((k) => localStorage.removeItem(k)));
  const reg = async () => (await readDb(page, REG)).meta.filter((r) => r.key.startsWith("focus-adoption:")).map((r) => ({ key: r.key, ...r.value }));
  const regOf = (rows, prefix) => rows.filter((r) => r.key.startsWith(`focus-adoption:${prefix}`));
  const go = async (userId) => {
    const id = await setActiveAccount(page, userId);
    await page.goto(U("/focus"));
    await waitShell(page);
    await sleep(1200);
    return id;
  };
  const alertsWith = (text) => page.locator('[role="status"]').filter({ hasText: text });
  const ownerless = (n) => alertsWith("Earlier Focus data found on this device").filter({ hasText: `${n} unsent cycle(s) were saved by the browser before accounts` });
  const confirmDialog = async (title) => {
    const dlg = page.getByRole("alertdialog");
    await dlg.waitFor({ timeout: 5000 });
    const shown = (await dlg.innerText()).includes(title);
    return { dlg, shown };
  };
  const pollUntil = async (fn, pred, timeout = 8000) => {
    const end = Date.now() + timeout;
    let v = await fn();
    while (!pred(v) && Date.now() < end) {
      await sleep(150);
      v = await fn();
    }
    return v;
  };
  const netBad = (i) => ({
    mutating: logs.requests.slice(i).filter((r) => !/^GET /.test(r) || /\/api\//.test(r)),
    offOrigin: logs.urls.slice(i).filter((u) => !u.startsWith(page.url().split("/local/")[0]) && !/^(data|blob|about):/.test(u)),
  });

  // ---------------------------------------------------------------- setup: the owner account's profile exists, back on the device profile, legacy keys seeded
  let idOwner = null;
  let idB = null;
  let devBase = null;
  await step("FL0", "setup: account profile fl-owner is created (registry), device profile active again, bare + ghost-scoped + owner-scoped legacy keys seeded, no legacy registry rows yet", async () => {
    idOwner = await go(OWNER);
    idB = await accountProfileId(page, "user-b");
    await go(null);
    await clearKeys();
    await setKey(PK, bare);
    await setKey(`${PK}:${GHOST}`, ghost);
    await setKey(`${PK}:${OWNER}`, owner);
    await page.reload();
    await waitShell(page);
    await page.getByText("Earlier Focus data found on this device").first().waitFor({ timeout: 10000 });
    const profiles = (await readDb(page, REG)).profiles.map((p) => p.id);
    devBase = await readDb(page);
    const rows = await reg();
    return [profiles.includes(idOwner) && /^acct-[0-9a-f]{24}$/.test(idOwner) && !devBase.focusPending.some((x) => /^fl-/.test(x.opId)) && rows.length === 0, { idOwner, profiles, registryRows: rows.length }];
  });

  // ---------------------------------------------------------------- (1) what the panel lists, with honest counts, nothing done by itself
  await step("FL1", "device profile: panel lists exactly the 2 ownerless batches with honest counts (bare 2, fl-ghost 3) plus an info alert for the owner account's data; nothing imported, nothing in the registry", async () => {
    const a2 = await ownerless(2).count();
    const a3 = await ownerless(3).count();
    const all = await alertsWith("Earlier Focus data found on this device").count();
    const other = alertsWith("Earlier Focus data of another account");
    const otherText = (await other.first().innerText().catch(() => "")).replace(/\s+/g, " ");
    const otherButtons = await other.getByRole("button").count();
    const adoptButtons = await page.getByRole("button", { name: "Adopt into this profile" }).count();
    const discardButtons = await alertsWith("Earlier Focus data found on this device").getByRole("button", { name: "Discard" }).count();
    const db = await readDb(page);
    const rows = await reg();
    return [
      a2 === 1 && a3 === 1 && all === 2 && (await other.count()) === 1 && otherText.includes("This device holds earlier Focus data of another account that has its own profile. Open that account to import it.") &&
        otherButtons === 0 && adoptButtons === 2 && discardButtons === 2 && !db.focusPending.some((x) => /^fl-/.test(x.opId)) && !db.timeEntry.some((x) => /^fl-/.test(x.opId)) && rows.length === 0,
      { a2, a3, all, other: await other.count(), otherText, otherButtons, adoptButtons, discardButtons, registry: rows.length },
    ];
  });

  // ---------------------------------------------------------------- (2) adopt in the device profile
  let batchIds = {};
  await step("FL2", "Adopt bare then fl-ghost (each: click, dialog 'Adopt this data into this profile?', Confirm): original opIds + fields in focusPending, marker rows legacy-adopted:<batch> with the seeded opIds, registry rows adopted by 'device', NO outbox op, nothing sent, legacy keys kept", async () => {
    await env.mark();
    const n0 = logs.requests.length;
    const before = await readDb(page);
    await ownerless(2).getByRole("button", { name: "Adopt into this profile" }).click();
    const d1 = await confirmDialog("Adopt this data into this profile?");
    await d1.dlg.getByRole("button", { name: "Cancel" }).click(); // cancel first: nothing may be written
    await d1.dlg.waitFor({ state: "detached", timeout: 5000 });
    const afterCancel = await readDb(page);
    const regAfterCancel = (await reg()).length;
    const stillTwo = await ownerless(2).count();
    await ownerless(2).getByRole("button", { name: "Adopt into this profile" }).click();
    const d2 = await confirmDialog("Adopt this data into this profile?");
    await d2.dlg.getByRole("button", { name: "Confirm" }).click();
    await d2.dlg.waitFor({ state: "detached", timeout: 8000 });
    await ownerless(2).waitFor({ state: "detached", timeout: 10000 });
    await ownerless(3).getByRole("button", { name: "Adopt into this profile" }).click();
    const d3 = await confirmDialog("Adopt this data into this profile?");
    await d3.dlg.getByRole("button", { name: "Confirm" }).click();
    await d3.dlg.waitFor({ state: "detached", timeout: 8000 });
    await ownerless(3).waitFor({ state: "detached", timeout: 10000 });
    const rows = await pollUntil(reg, (r) => regOf(r, "bare:").length === 1 && regOf(r, `scoped:${GHOST}:`).length === 1 && regOf(r, "bare:")[0].status === "adopted" && regOf(r, `scoped:${GHOST}:`)[0].status === "adopted");
    await sleep(1500);
    const { db, o } = await env.delta(() => true, 500);
    const net = netBad(n0);
    const stored = (seed) => seed.map((s) => db.focusPending.find((x) => x.opId === s.opId));
    const fieldsOk = [...bare, ...ghost].every((s) => sameFields(db.focusPending.find((x) => x.opId === s.opId), s));
    const bareReg = regOf(rows, "bare:")[0];
    const ghostReg = regOf(rows, `scoped:${GHOST}:`)[0];
    batchIds = { bare: bareReg?.batchId, ghost: ghostReg?.batchId };
    const marker = (b) => db.focusMeta.find((m) => m.key === `legacy-adopted:${b}`);
    const k = await keys();
    return [
      afterCancel.focusPending.length === before.focusPending.length && regAfterCancel === 0 && stillTwo === 1 && d1.shown && d2.shown && d3.shown &&
        fieldsOk && stored(bare).length === 2 && !db.focusPending.some((x) => ids(owner).includes(x.opId)) &&
        db.focusPending.length === before.focusPending.length + 5 && !db.timeEntry.some((x) => /^fl-/.test(x.opId)) &&
        bareReg.profile === "device" && ghostReg.profile === "device" && typeof bareReg.completedAt === "number" && typeof ghostReg.completedAt === "number" &&
        JSON.stringify(marker(bareReg.batchId)?.value.opIds) === JSON.stringify(ids(bare)) && marker(bareReg.batchId)?.value.sessionAdopted === false &&
        JSON.stringify(marker(ghostReg.batchId)?.value.opIds) === JSON.stringify(ids(ghost)) &&
        o.length === 0 &&
        net.mutating.length === 0 && net.offOrigin.length === 0 &&
        k[PK] === JSON.stringify(bare) && k[`${PK}:${GHOST}`] === JSON.stringify(ghost) && k[`${PK}:${OWNER}`] === JSON.stringify(owner),
      { cancelKeptEverything: afterCancel.focusPending.length === before.focusPending.length && regAfterCancel === 0, fieldsOk, added: db.focusPending.length - before.focusPending.length, registry: rows.map((r) => [r.key.slice(0, 40), r.status, r.profile]), outboxSince: o, network: net, keys: Object.keys(k) },
    ];
  });
  await step("FL2b", "after adoption the panel no longer offers the adopted batches (state adopted-here renders nothing) and a reload does not re-offer them; the owner batch stays an info alert; pending rows stay unsent (still no outbox row, no timeEntry)", async () => {
    await page.reload();
    await waitShell(page);
    await sleep(1500);
    await alertsWith("Earlier Focus data of another account").first().waitFor({ timeout: 10000 });
    const left = await alertsWith("Earlier Focus data found on this device").count();
    const adoptButtons = await page.getByRole("button", { name: "Adopt into this profile" }).count();
    const { db, o } = await env.delta(() => true, 500);
    return [left === 0 && adoptButtons === 0 && o.length === 0 && !db.timeEntry.some((x) => /^fl-/.test(x.opId)) && db.focusPending.filter((x) => /^fl-(bare|ghost)-/.test(x.opId)).length === 5, { left, adoptButtons, outbox: o, pending: db.focusPending.filter((x) => /^fl-/.test(x.opId)).length }];
  });

  // ---------------------------------------------------------------- (3) another profile: read-only, cannot re-adopt
  await step("FL3", "profile B (user-b): the adopted batches show 'Earlier Focus data already adopted' with the read-only text, NO Adopt/Discard/any button on them, no new rows in B or the device DB, registry rows unchanged", async () => {
    const devBefore = await readDb(page);
    const regBefore = JSON.stringify(await reg());
    await go("user-b");
    const done = alertsWith("Earlier Focus data already adopted");
    await done.first().waitFor({ timeout: 10000 });
    const n = await done.count();
    const texts = [];
    for (let i = 0; i < n; i++) texts.push((await done.nth(i).innerText()).replace(/\s+/g, " "));
    const buttonsInside = await done.getByRole("button").count();
    const adoptButtons = await page.getByRole("button", { name: "Adopt into this profile" }).count();
    const importButtons = await page.getByRole("button", { name: "Import into this profile" }).count();
    const ownerlessAlerts = await alertsWith("Earlier Focus data found on this device").count();
    const bDb = await readDbIfExists(page, dbNameOf(idB));
    const devAfter = await readDb(page);
    const regAfter = JSON.stringify(await reg());
    const bFl = bDb ? { pending: bDb.focusPending.length, entries: bDb.timeEntry.length, meta: bDb.focusMeta.length, outbox: bDb.outbox.length } : null;
    return [
      n === 2 && texts.every((t) => t.includes("This data was already adopted by another profile on this device. It cannot be adopted again here.")) && buttonsInside === 0 && adoptButtons === 0 && importButtons === 0 && ownerlessAlerts === 0 &&
        !!bFl && bFl.pending === 0 && bFl.entries === 0 && !bDb.focusMeta.some((m) => /^legacy-adopted:/.test(m.key)) && devAfter.focusPending.length === devBefore.focusPending.length && regBefore === regAfter,
      { n, texts: texts.map((t) => t.slice(0, 90)), buttonsInside, adoptButtons, importButtons, ownerlessAlerts, bFl },
    ];
  });

  // ---------------------------------------------------------------- (4) scoped import, matching account only
  await step("FL4", "account fl-owner (profile id = acct-sha256(userId)): shows 'Earlier Focus data of this account' for ITS scoped keys; Import (Cancel keeps nothing, Confirm copies) writes exactly its 2 cycles with original opIds, verified marker, registry adopted by that profile, no outbox, keys kept; bare/ghost data not imported", async () => {
    await go(OWNER);
    const card = alertsWith("Earlier Focus data of this account");
    await card.first().waitFor({ timeout: 10000 });
    const text = (await card.first().innerText()).replace(/\s+/g, " ");
    const before = await readDb(page, dbNameOf(idOwner));
    const devBefore = await readDb(page);
    const n0 = logs.requests.length;
    await card.getByRole("button", { name: "Import into this profile" }).click();
    const d1 = await confirmDialog("Import into this profile?");
    await d1.dlg.getByRole("button", { name: "Cancel" }).click();
    await d1.dlg.waitFor({ state: "detached", timeout: 5000 });
    const afterCancel = await readDb(page, dbNameOf(idOwner));
    await card.getByRole("button", { name: "Import into this profile" }).click();
    const d2 = await confirmDialog("Import into this profile?");
    await d2.dlg.getByRole("button", { name: "Confirm" }).click();
    await d2.dlg.waitFor({ state: "detached", timeout: 8000 });
    const db = await pollUntil(() => readDb(page, dbNameOf(idOwner)), (d) => d.focusMeta.some((m) => m.key === `import:${OWNER}` && m.value.status === "verified"));
    const rows = await pollUntil(reg, (r) => regOf(r, `scoped:${OWNER}:`).some((x) => x.status === "adopted"));
    await sleep(1000);
    const devAfter = await readDb(page);
    const net = netBad(n0);
    const marker = db.focusMeta.find((m) => m.key === `import:${OWNER}`);
    const ownerReg = regOf(rows, `scoped:${OWNER}:`)[0];
    const k = await keys();
    return [
      text.includes("2 unsent cycle(s) saved in this browser for this account can be imported into this profile.") && d1.shown && d2.shown && afterCancel.focusPending.length === before.focusPending.length &&
        JSON.stringify(db.focusPending.map((x) => x.opId).sort()) === JSON.stringify(ids(owner).sort()) && owner.every((s) => sameFields(db.focusPending.find((x) => x.opId === s.opId), s)) &&
        marker?.value.status === "verified" && JSON.stringify(marker.value.opIds) === JSON.stringify(ids(owner)) &&
        ownerReg?.profile === idOwner && typeof ownerReg.completedAt === "number" && db.outbox.length === before.outbox.length && db.timeEntry.length === before.timeEntry.length &&
        devAfter.focusPending.length === devBefore.focusPending.length && !db.focusPending.some((x) => /^fl-(bare|ghost)/.test(x.opId)) &&
        net.mutating.length === 0 && net.offOrigin.length === 0 && k[`${PK}:${OWNER}`] === JSON.stringify(owner),
      { text: text.slice(0, 130), pending: db.focusPending.map((x) => x.opId), marker: marker?.value, ownerReg: ownerReg && [ownerReg.status, ownerReg.profile], outboxDelta: db.outbox.length - before.outbox.length, network: net },
    ];
  });
  await step("FL4b", "after the verified import the panel offers 'Remove old copy' (confirm required): Cancel keeps the owner keys, Confirm removes ONLY the owner's scoped keys; imported rows and the other legacy keys stay", async () => {
    const card = alertsWith("Imported Focus data is still in the browser");
    await card.first().waitFor({ timeout: 10000 });
    const bodyOk = (await card.first().innerText()).includes("The import was verified. You can remove the old browser copy now; nothing in this profile is affected.");
    await card.getByRole("button", { name: "Remove old copy" }).click();
    const d1 = await confirmDialog("Remove the old browser copy?");
    await d1.dlg.getByRole("button", { name: "Cancel" }).click();
    await d1.dlg.waitFor({ state: "detached", timeout: 5000 });
    const keptAfterCancel = (await keys())[`${PK}:${OWNER}`] === JSON.stringify(owner);
    await card.getByRole("button", { name: "Remove old copy" }).click();
    const d2 = await confirmDialog("Remove the old browser copy?");
    await d2.dlg.getByRole("button", { name: "Confirm" }).click();
    await d2.dlg.waitFor({ state: "detached", timeout: 8000 });
    await card.first().waitFor({ state: "detached", timeout: 10000 });
    const k = await keys();
    const db = await readDb(page, dbNameOf(idOwner));
    return [
      bodyOk && d1.shown && d2.shown && keptAfterCancel && !(`${PK}:${OWNER}` in k) && !(`${SK}:${OWNER}` in k) && k[PK] === JSON.stringify(bare) && k[`${PK}:${GHOST}`] === JSON.stringify(ghost) &&
        owner.every((s) => sameFields(db.focusPending.find((x) => x.opId === s.opId), s)),
      { keptAfterCancel, keys: Object.keys(k), pending: db.focusPending.map((x) => x.opId) },
    ];
  });

  // ---------------------------------------------------------------- (5) discard needs a confirm step
  await step("FL5", "device profile, new ownerless data (bare 2 + fl-ghost2 1): Discard opens a dialog and deletes nothing; Cancel keeps keys + panel; Confirm removes ONLY that batch's keys, records 'discarded' in the registry, and leaves adopted rows + markers", async () => {
    await go(null);
    await setKey(PK, bare2);
    await setKey(`${PK}:${GHOST2}`, ghost2);
    await page.reload();
    await waitShell(page);
    await ownerless(2).first().waitFor({ timeout: 10000 });
    const regBefore = await reg();
    const devBefore = await readDb(page);
    const both = (await ownerless(2).count()) === 1 && (await ownerless(1).count()) === 1;
    await ownerless(2).getByRole("button", { name: "Discard" }).click();
    const d1 = await confirmDialog("Discard earlier Focus data?");
    const dlgText = (await d1.dlg.innerText()).replace(/\s+/g, " ");
    const keysOpen = await keys();
    const regOpen = (await reg()).length;
    await d1.dlg.getByRole("button", { name: "Cancel" }).click();
    await d1.dlg.waitFor({ state: "detached", timeout: 5000 });
    await sleep(500);
    const keysCancel = await keys();
    const panelAfterCancel = await ownerless(2).count();
    const regCancel = (await reg()).length;
    await ownerless(2).getByRole("button", { name: "Discard" }).click();
    const d2 = await confirmDialog("Discard earlier Focus data?");
    await d2.dlg.getByRole("button", { name: "Confirm" }).click();
    await d2.dlg.waitFor({ state: "detached", timeout: 8000 });
    await ownerless(2).waitFor({ state: "detached", timeout: 10000 });
    const rows = await pollUntil(reg, (r) => regOf(r, "bare:").filter((x) => x.status === "discarded").length === 1);
    const k = await keys();
    const db = await readDb(page);
    const want = JSON.stringify({ [PK]: JSON.stringify(bare2), [`${PK}:${GHOST}`]: JSON.stringify(ghost), [`${PK}:${GHOST2}`]: JSON.stringify(ghost2) });
    return [
      both && d1.shown && d2.shown && dlgText.includes("These cycles and the session are removed from this device and cannot be recovered. The decision is recorded.") &&
        JSON.stringify(keysOpen) === want && JSON.stringify(keysCancel) === want && panelAfterCancel === 1 && regOpen === regBefore.length && regCancel === regBefore.length &&
        !(PK in k) && k[`${PK}:${GHOST}`] === JSON.stringify(ghost) && k[`${PK}:${GHOST2}`] === JSON.stringify(ghost2) &&
        regOf(rows, "bare:").filter((x) => x.status === "discarded").length === 1 && regOf(rows, "bare:").filter((x) => x.status === "adopted").length === 1 &&
        (await ownerless(1).count()) === 1 && ids([...bare, ...ghost]).every((id) => db.focusPending.some((x) => x.opId === id)) && !db.focusPending.some((x) => ids(bare2).includes(x.opId)) &&
        db.focusMeta.filter((m) => /^legacy-adopted:/.test(m.key)).length === devBefore.focusMeta.filter((m) => /^legacy-adopted:/.test(m.key)).length,
      { both, keysOpen: Object.keys(keysOpen), keysCancel: Object.keys(keysCancel), panelAfterCancel, regBefore: regBefore.length, regCancel, regNow: rows.map((r) => [r.key.slice(0, 30), r.status]), keysNow: Object.keys(k) },
    ];
  });

  // ---------------------------------------------------------------- cleanup: leave the device profile active and clean for later sections
  await step("FL6", "cleanup: test legacy keys and the fl-* focus rows removed, the DEVICE profile is the active profile again (registry activeProfile = 'device')", async () => {
    await clearKeys();
    await go(null);
    await page.evaluate(async () => {
      for (const name of ["planexa-local-device", ...(await indexedDB.databases()).map((d) => d.name).filter((n) => /^planexa-local-acct-/.test(n))]) {
        const db = await new Promise((res, rej) => {
          const r = indexedDB.open(name);
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        if (db.objectStoreNames.contains("focusPending")) {
          await new Promise((res, rej) => {
            const tx = db.transaction(["focusPending", "focusMeta"], "readwrite");
            for (const s of ["focusPending", "focusMeta"]) {
              const store = tx.objectStore(s);
              const c = store.openCursor();
              c.onsuccess = () => {
                const cur = c.result;
                if (!cur) return;
                const key = String(cur.key);
                if (/^fl-/.test(key) || /^legacy-adopted:|^import:fl-/.test(key)) cur.delete();
                cur.continue();
              };
            }
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
          });
        }
        db.close();
      }
    });
    await page.goto(U("/focus"));
    await waitShell(page);
    await sleep(1000);
    const meta = (await readDb(page, REG)).meta.find((m) => m.key === "activeProfile");
    const dev = await readDb(page);
    const k = await keys();
    const leftPanel = await alertsWith("Earlier Focus data").count();
    return [meta?.value === "device" && Object.keys(k).length === 0 && !dev.focusPending.some((x) => /^fl-/.test(x.opId)) && leftPanel === 0, { active: meta?.value, keys: Object.keys(k), leftPanel }];
  });
  await step("FL7", "whole section: nothing went to a network or an API (no API-ish, no off-origin request; per-action windows also assert no non-GET)", async () => {
    const l = leaks(logs);
    return [l.apiish.length === 0 && l.offOrigin.length === 0, { leaks: l }];
  });
}

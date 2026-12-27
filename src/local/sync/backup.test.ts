/* Edits set aside by sync are user data: they survive a Backup in every restore mode, and restore never links. */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { createBackup, executeRestore, inspectBackup, planRestore, type RestoreMode } from "../backup";
import { profileOf } from "../backup/test-fixtures";
import { openLocalDb, removeProfileData } from "../db";

const entry = { id: "TASK|11111111-1111-4111-8111-111111111111|conflict", recordKey: "TASK|11111111-1111-4111-8111-111111111111", kind: "conflict", type: "TASK", localId: "11111111-1111-4111-8111-111111111111", at: 5, local: { title: "mine" }, remote: { title: "theirs" }, base: { title: "old" } };
let seq = 0;

describe("syncRecovery in Backup", () => {
  for (const mode of ["empty-profile", "replace", "merge", "import-as-new"] as RestoreMode[]) {
    it(`round-trips through ${mode}`, async () => {
      const source = await openLocalDb(`sync-backup-${++seq}`);
      await source.table("syncRecovery").put(entry);
      await source.table("syncState").put({ key: "link", accountId: "u", status: "linked", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
      const { blob } = await createBackup(source, { id: profileOf(source), mode: "no-account" });
      // "empty-profile" restores the same profile after its data is gone.
      let target = source;
      if (mode === "empty-profile") {
        const profile = profileOf(source);
        await removeProfileData(profile);
        target = await openLocalDb(profile);
      }
      if (mode === "replace") await source.table("syncRecovery").clear();
      const plan = await planRestore(target, await inspectBackup(blob), mode);
      expect(plan.blockers).toEqual([]);
      await executeRestore(target, plan, mode === "replace" ? { confirmDestructive: "REPLACE" } : {});
      expect(await target.table("syncRecovery").toArray()).toEqual([entry]);
      // The link is never restored or switched on; a linked target is switched off.
      const link = (await target.table("syncState").get("link")) as { status: string } | undefined;
      expect(link?.status ?? "off").toBe("off");
    });
  }
});

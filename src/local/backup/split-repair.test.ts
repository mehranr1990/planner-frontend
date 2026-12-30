import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { expectRepaired, splitBeforeUpgrade } from "../repos/plan/split-fixtures";
import type { BlockRow } from "../repos/plan/rows";
import { createBackup, inspectBackup } from "./index";
import { dropProfile, freshDb, newProfileId } from "./test-fixtures";
import { buildZip, openZip } from "./zip";

it("restoring a backup from before schema v17 hides edits left past an old split, as the upgrade does", async () => {
  const profile = newProfileId();
  const db = await freshDb(profile);
  await db.table("planBlocks").bulkPut(splitBeforeUpgrade());
  const { blob } = await createBackup(db, { id: profile, mode: "no-account" }, { newId: () => "backup-split-0001" });
  // The same file as an older app wrote it.
  const zip = await openZip(blob);
  const files = await Promise.all(zip.entries.map(async (entry) => ({ name: entry.name, data: await zip.read(entry.name) })));
  const manifest = files.find((f) => f.name === "manifest.json")!;
  manifest.data = new TextEncoder().encode(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(manifest.data)), dbSchemaVersion: 14 }));

  const inspection = await inspectBackup(buildZip(files));
  expect(inspection.fatal).toBeUndefined();
  expectRepaired(inspection.rows.planBlocks as unknown as BlockRow[]);
  await dropProfile(profile);
});

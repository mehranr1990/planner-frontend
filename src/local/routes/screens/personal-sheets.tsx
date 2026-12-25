"use client";

// The online Personal layout mounts the SheetHost for every Personal route (?sheet=<id>). Locally:
// - expense, goal, habit, mood, reschedule, quick-add run on local repositories unchanged;
// - note runs with the local notes seam (same scoped personalGap the Notes screen uses);
// - voice needs the file/voice store of P16 and says so instead of failing on the API.
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { SheetHost } from "@/features/sheets/sheet-host";
import { SHEET_PARAM } from "@/features/sheets/sheet-params";
import { useLocalProfile } from "../../repos";
import { makeRepoContext } from "../../repos/shared/context";
import { NotAvailableNotice } from "./not-available";
import { createLocalPersonalGap } from "./notes-personal-gap";

function Gate() {
  const params = useSearchParams();
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const sheet = params.get(SHEET_PARAM);
  const withNotes = useMemo(
    () => (db ? { ...repositories, personalGap: createLocalPersonalGap(db, makeRepoContext()) } : null),
    [db, repositories],
  );
  if (sheet === "voice") return <NotAvailableNotice compact feature="voice" />;
  if (sheet === "note" && withNotes) {
    return (
      <DataProvider repositories={withNotes}>
        <SheetHost />
      </DataProvider>
    );
  }
  return <SheetHost />;
}

export function PersonalSheets() {
  return (
    <Suspense fallback={null}>
      <Gate />
    </Suspense>
  );
}

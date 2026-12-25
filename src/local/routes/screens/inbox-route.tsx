"use client";

// Mirrors personal/inbox/page.tsx: the real screen on local repositories, with `personalGap` served locally for this
// subtree only (capture history, parse, and the target lists of the conversion dialog). The Inbox repository itself
// carries `convert`, so Journal / Brain Dump / Event / Reminder go through the same dialog as online, atomically.
import Link from "next/link";
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { InboxScreen } from "@/features/inbox/inbox-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";
import { useLocalProfile } from "../../repos";
import { makeRepoContext } from "../../repos/shared/context";
import { captureMessages as m } from "./capture-messages";
import { createLocalCapturePersonalGap } from "./capture-personal-gap";
import { NotAvailableNotice } from "./not-available";
import { PersonalSheets } from "./personal-sheets";

/** The way into the offline voice sheet (the local shell has no quick-create menu): records on this device, saves to the Inbox. */
function VoiceEntry() {
  const lang = useBootLang();
  return (
    <p className="mx-auto max-w-[640px] px-3 pt-2 text-sm">
      <Link href="/personal/inbox?sheet=voice" className="underline" data-local-screen="voice-entry">
        {bt({ fa: "ضبط یادداشت صوتی", en: "Record a voice note" }, lang)}
      </Link>
    </p>
  );
}

export default function InboxRoute() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalCapturePersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return <NotAvailableNotice compact feature="inbox" />;
  return (
    <ModuleGate module="inbox">
      <VoiceEntry />
      <DataProvider repositories={scoped}>
        <Suspense fallback={null}>
          <InboxScreen />
        </Suspense>
      </DataProvider>
      <PersonalSheets />
    </ModuleGate>
  );
}

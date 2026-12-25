"use client";

// Mirrors personal/inbox/page.tsx: the real screen on local repositories, with `personalGap` served locally for this
// subtree only (capture history, parse, and the target lists of the conversion dialog). The Inbox repository itself
// carries `convert`, so Journal / Brain Dump / Event / Reminder go through the same dialog as online, atomically.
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

/** Voice capture and its recording clean-up are P16 (file store): said plainly, not an empty panel. */
function VoiceNotice() {
  const lang = useBootLang();
  return (
    <section data-local-screen="voice-capture-notice" role="note" className="mx-auto max-w-[640px] p-3 text-sm text-fg-secondary">
      <p className="font-medium text-fg">{bt(m.voiceTitle, lang)}</p>
      <p className="mt-1">{bt(m.voiceBody, lang)}</p>
    </section>
  );
}

export default function InboxRoute() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalCapturePersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return <NotAvailableNotice compact feature="inbox" />;
  return (
    <ModuleGate module="inbox">
      <DataProvider repositories={scoped}>
        <Suspense fallback={null}>
          <InboxScreen />
        </Suspense>
      </DataProvider>
      <VoiceNotice />
    </ModuleGate>
  );
}

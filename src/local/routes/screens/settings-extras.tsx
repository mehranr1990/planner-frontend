"use client";

// Settings pieces the real SettingsScreen cannot show locally because they sit behind `personalGap` (a live-API
// marker): working intervals are the real editor under a gap scoped to that one component; the test notification is
// an in-app inbox row; retention, communications, push/email and account data say honestly why they are unavailable.
import { useMemo, useState } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { UtilityCard, UtilityField } from "@/design-system/surfaces/utility-card";
import { WorkingIntervals } from "@/features/planning/working-intervals";
import { bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";
import { useLocalProfile } from "../../repos";
import { createTestNotification } from "../../repos/settings/notifications-gate";
import { settingsMessages as m } from "../../repos/settings/messages";
import { makeRepoContext } from "../../repos/shared/context";
import { createLocalCalendarPersonalGap } from "./calendar-personal-gap";
import { DeviceSettingsSection } from "./device-section";

/** The real working-intervals editor (planning.getWorkingHours / setWorkingHours served by the plan lane). Nothing else reads this gap. */
function LocalWorkingIntervals() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalCalendarPersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return null;
  return (
    <DataProvider repositories={scoped}>
      <WorkingIntervals />
    </DataProvider>
  );
}

function LocalTestNotification() {
  const lang = useBootLang();
  const { db } = useLocalProfile();
  const [state, setState] = useState<"idle" | "done" | "off">("idle");
  const send = async () => {
    if (!db) return;
    try {
      await createTestNotification(db, makeRepoContext(), { title: bt(m.testTitle, lang), body: bt(m.testBody, lang) });
      setState("done");
    } catch {
      setState("off");
    }
  };
  return (
    <UtilityField className="flex-col items-stretch gap-2 py-3" data-local-settings="test-notification">
      <span>{bt(m.testTitle, lang)}</span>
      <p className="text-xs font-normal text-fg-muted">{bt(m.testHelp, lang)}</p>
      <div>
        <Button disabled={!db} onClick={() => void send()}>
          {bt(m.testSend, lang)}
        </Button>
      </div>
      {state === "done" ? <p role="status">{bt(m.testDone, lang)}</p> : null}
      {state === "off" ? <p role="alert">{bt(m.testOff, lang)}</p> : null}
    </UtilityField>
  );
}

function Note({ id, title, body }: { id: string; title: string; body: string }) {
  return (
    <UtilityField className="flex-col items-stretch gap-1 py-3" data-local-settings={id}>
      <span>{title}</span>
      <p className="text-xs font-normal text-fg-muted">{body}</p>
    </UtilityField>
  );
}

export function SettingsExtras() {
  const lang = useBootLang();
  return (
    <UtilityCard as="section" aria-label={bt(m.extrasTitle, lang)} data-local-settings="extras" className="flex flex-col gap-2">
      <h2 className="type-title">{bt(m.extrasTitle, lang)}</h2>
      <LocalWorkingIntervals />
      <DeviceSettingsSection />
      <LocalTestNotification />
      <Note id="channels" title={bt({ fa: "ایمیل و اعلان فشاری", en: "Email and push" }, lang)} body={bt(m.channelsNote, lang)} />
      <Note id="communications" title={bt(m.communicationsTitle, lang)} body={bt(m.communicationsNote, lang)} />
      <Note id="retention" title={bt(m.retentionTitle, lang)} body={bt(m.retentionNote, lang)} />
      <Note id="account" title={bt({ fa: "حساب و داده", en: "Account and data" }, lang)} body={bt(m.accountNote, lang)} />
    </UtilityCard>
  );
}

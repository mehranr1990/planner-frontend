"use client";

// Mirrors personal/settings/page.tsx. Device preferences (language, digits, calendar, theme, planner settings) are
// stored by the local locale root (boot/local-locale-root.tsx -> localStorage). Working hours come from the plan
// lane, reminders from the habits lane, notification preferences from the settings lane (`notifications` slot: in-app
// channel + quiet hours; email/push are refused). `personalGap` is NOT set for the screen: its readers
// (retention would spin forever without an account, communications are server-only) would misbehave, so the pieces that
// sit behind it are served next to the screen by SettingsExtras (working intervals, in-app test notification) or
// explained honestly there (retention, communications, push/email, account/export = P16).
import { SettingsScreen } from "@/features/settings/settings-screen";
import { SettingsExtras } from "./settings-extras";

export default function SettingsRoute() {
  return (
    <>
      <SettingsScreen />
      <SettingsExtras />
    </>
  );
}

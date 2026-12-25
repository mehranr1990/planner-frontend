"use client";

// Mirrors (focus)/personal/focus/page.tsx: the real Focus screen on the profile database. LocalFocusProvider is
// mounted once above every route (LocalProviders), not here.
import { Suspense } from "react";
import { FocusScreen } from "@/features/focus/focus-screen";
import { FocusLegacyPanel } from "./focus-legacy-panel";

export default function FocusRoute() {
  return (
    <>
      <FocusLegacyPanel className="m-4" />
      <Suspense fallback={null}>
        <FocusScreen />
      </Suspense>
    </>
  );
}

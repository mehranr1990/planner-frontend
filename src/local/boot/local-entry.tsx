"use client";

import { useEffect } from "react";
import { installLeaveFlush } from "../routes/drafts";
import { installClickDelegation } from "../routes/navigation";
import { LocalRouteView } from "../routes/route-view";
import { warmScreens } from "../routes/screens";
import { captureInstallPrompt, registerLocalSw } from "./adapters";
import { LocalFrame } from "./local-frame";
import { LocalProviders } from "./local-providers";

/** The whole local app. Browser-only: it reads localStorage, IndexedDB and the address bar. */
export function LocalEntry() {
  useEffect(() => {
    const offClicks = installClickDelegation();
    const offFlush = installLeaveFlush();
    captureInstallPrompt();
    void registerLocalSw({ lang: document.documentElement.lang || "fa" });
    const warm = window.setTimeout(() => navigator.onLine && warmScreens(), 4000);
    return () => {
      window.clearTimeout(warm);
      offClicks();
      offFlush();
    };
  }, []);
  return (
    <LocalProviders>
      <LocalFrame>
        <LocalRouteView />
      </LocalFrame>
    </LocalProviders>
  );
}

"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { getApiClient, isLiveApi } from "@/api/runtime";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";

/** Only the approved coarse page enum: no URLs, IDs, queries, journal/mood text or timestamps. */
export function PersonalNavigationTelemetry() {
  const path = usePathname();
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!isLiveApi()) return;
    const pages = { tasks: "tasks", "my-day": "overview", calendar: "calendar", habits: "habits", goals: "goals", finance: "finance", inbox: "capture", "brain-dump": "capture" } as const;
    const section = path.split("/")[2];
    const page = path === "/personal" ? "overview" : pages[section as keyof typeof pages];
    if (!page) { last.current = null; return; }
    if (page === last.current) return;
    last.current = page;
    void createApiPersonalGapServices(getApiClient()).telemetry.createAnalyticsNavigation({ body: { eventId: crypto.randomUUID(), page } }).catch(() => {
      // Observability must not block navigation; no automatic retry and no private diagnostics.
    });
  }, [path]);
  return null;
}

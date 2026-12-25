"use client";

// Mirrors personal/review/page.tsx (index: this week's review) and personal/review/[week]/page.tsx.
// Rows: /personal/review (no :week) and /personal/review/:week, both to this screen.
import { Suspense, useEffect } from "react";
import { WeeklyReviewScreen } from "@/features/review/review-screen";
import { currentReviewHref } from "@/features/personal/review-week";
import { usePlannerSettings } from "@/features/planner-settings/use-planner-settings";
import { parseDateParam } from "@/lib/dates/date-param";
import { localNavigate } from "../navigation";
import NotFoundScreen from "./not-found";

function ReviewIndex() {
  const settings = usePlannerSettings();
  const href = currentReviewHref(settings.week);
  useEffect(() => {
    localNavigate(href, { replace: true });
  }, [href]);
  return null;
}

export default function ReviewRoute({ params }: { params: Record<string, string> }) {
  const week = params.week;
  if (!week) return <ReviewIndex />;
  if (!parseDateParam(week)) return <NotFoundScreen />;
  return (
    <Suspense fallback={null}>
      <WeeklyReviewScreen weekParam={week} />
    </Suspense>
  );
}

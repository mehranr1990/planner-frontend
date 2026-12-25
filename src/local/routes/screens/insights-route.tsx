"use client";

// Mirrors personal/insights/page.tsx: the real Insights screen on local repositories, plus a completeness note
// under it (how many days of the period have records, which sources did not answer). The domain types have no field
// for that, so the local repository's `coverage` is read here and shown in plain words.
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import { getPlannerToday } from "@/data/clock";
import { DataProvider, useRepositories } from "@/data/provider";
import type { InsightsPeriod } from "@/data/domain";
import { InsightsScreen } from "@/features/insights/insights-screen";
import { parseInsightsPeriod } from "@/features/insights/domain/insights";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { usePreferences } from "@/features/preferences/use-preferences";
import { formatNumber } from "@/lib/locale/digits";
import { createLocalStatisticsGap, type InsightCoverage, type InsightSourceName } from "../../repos/insights";
import { useLocalProfile } from "../../repos";
import { makeRepoContext } from "../../repos/shared/context";
import { bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";

const SOURCE_NAMES: Record<InsightSourceName, { fa: string; en: string }> = {
  timeEntries: { fa: "زمان‌های ثبت‌شده تمرکز", en: "recorded focus time" },
  journal: { fa: "ثبت حال‌وهوا", en: "mood check-ins" },
  habits: { fa: "عادت‌ها", en: "habits" },
  tasks: { fa: "وظایف انجام‌شده", en: "completed tasks" },
};

function CoverageNote({ period }: { period: InsightsPeriod }) {
  const lang = useBootLang();
  const { digits } = usePreferences();
  const num = (n: number) => formatNumber(n, digits);
  const { insights } = useRepositories();
  const query = useQuery({ queryKey: ["local-insights-coverage", period], queryFn: () => insights.summary(getPlannerToday(), period) });
  const coverage = (query.data as { coverage?: InsightCoverage } | undefined)?.coverage;
  if (!coverage) return null;
  const missing = coverage.missing.map((name) => bt(SOURCE_NAMES[name], lang));
  return (
    <p data-local-slot="insights-coverage" className="mt-3 text-xs text-fg-secondary">
      {lang === "fa"
        ? `بر پایه رکوردهای این دستگاه: ${num(coverage.daysWithData)} روز از ${num(coverage.days)} روز این بازه داده دارد.`
        : `Based on this device's records: ${num(coverage.daysWithData)} of the period's ${num(coverage.days)} days have data.`}
      {missing.length
        ? lang === "fa"
          ? ` این منابع پاسخ ندادند: ${missing.join("، ")}.`
          : ` Sources that did not answer: ${missing.join(", ")}.`
        : ""}
      {lang === "fa" ? " زمان پروژه‌ها، تیم‌ها و شرکت‌ها روی این دستگاه ثبت نمی‌شود." : " Project, team and company time is not recorded on this device."}
    </p>
  );
}

// What "Detailed statistics" cannot know on this device (the response types have no field for it, so it is said here).
function StatisticsLimits() {
  const lang = useBootLang();
  return (
    <p data-local-slot="insights-statistics-limits" className="mt-1 text-xs text-fg-secondary">
      {lang === "fa"
        ? "آمار تفصیلی از رکوردهای این دستگاه محاسبه می‌شود. این موارد روی این دستگاه ثبت نمی‌شوند: بازبینی‌های هدف (پیشرفت مشاهده‌شده)، زمان دستی، نشست‌های شروع‌شده یا رهاشده، و دسته‌بندی ماتریس اولویت. وظایف تکرارشونده در آمار نیستند (رخدادهای آن‌ها یکی‌یکی روی این دستگاه ذخیره نمی‌شود). هدف‌های برنامه‌ریزی‌شده، متوقف‌شده، رهاشده و بایگانی‌شده در این دستگاه وضعیت جداگانه ندارند. عادت‌ها از روز شروع تا امروز و بدون روزهای استراحت شمرده می‌شوند و عادت‌های بایگانی‌شده در آمار نیستند."
        : "Detailed statistics are computed from this device's records. Not recorded on this device: goal reviews (observed progress), manual time entries, started or abandoned focus sessions, and the priority-matrix quadrants. Recurring tasks are left out (their occurrences are not stored one by one here). Planned, paused, abandoned and archived goals have no separate status on this device. Habits count from their start day through today, minus rest days; archived habits are not counted."}
    </p>
  );
}

function Body() {
  const period = parseInsightsPeriod(useSearchParams().get("period"));
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  // `personalGap` is mounted only around this subtree (a present gap makes other readers act as "live API"). Everything
  // below InsightsScreen that reads it is DetailedStatistics + its MetricSource rows: statistics, habits.getById and
  // goals.getById are real, anything else refuses.
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalStatisticsGap(db, makeRepoContext()) } : null), [db, repositories]);
  return (
    <>
      {scoped ? (
        <DataProvider repositories={scoped}>
          <InsightsScreen />
        </DataProvider>
      ) : (
        <InsightsScreen />
      )}
      <CoverageNote period={period} />
      {scoped ? <StatisticsLimits /> : null}
    </>
  );
}

export default function InsightsRoute() {
  return (
    <ModuleGate module="insights">
      <Suspense fallback={null}>
        <Body />
      </Suspense>
    </ModuleGate>
  );
}

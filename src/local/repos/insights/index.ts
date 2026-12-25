import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { createLocalInsights } from "./insights-repo";
import { createLocalReview } from "./review-repo";

/*
 * P15 final lane: Insights (real patterns over local records) and the Weekly review (persisted in `reviewWeekly`).
 * Personal search is not a Repositories slot (the command palette calls `personalGap.search.personal`): see
 * `createLocalPersonalSearch` in ./search and routes/screens/search-personal-gap.ts. Settings live in boot/prefs
 * (device preferences) plus the plan/habits lanes (working hours, reminders).
 */
export const INSIGHTS_SLOTS = ["insights", "review"] as const;
export type InsightsSlots = Pick<Repositories, (typeof INSIGHTS_SLOTS)[number]>;

export function createInsightsSlots(
  db: LocalDb,
  ctx: LocalRepoContext,
  repos: Pick<Repositories, "tasks" | "blocks" | "goals" | "habits" | "journal" | "finance" | "plan">,
): InsightsSlots {
  return { insights: createLocalInsights(db, ctx, repos), review: createLocalReview(db, ctx) };
}

export { createLocalPersonalSearch, type PersonalSearchInit, type PersonalSearchPage, type PersonalSearchHit, type SearchKind } from "./search";
export { INSIGHTS_REQUIRED_DAYS } from "./insights-repo";
export type { InsightCoverage, InsightSourceName, InsightSourceStatus, WithCoverage } from "./types";
export { createLocalStatistics, createLocalStatisticsGap, habitOutcomes } from "./statistics-gap";

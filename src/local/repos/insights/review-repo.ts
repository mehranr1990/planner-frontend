import type { Table } from "dexie";
import type { ReviewStep, WeeklyReview } from "@/data/domain";
import { RepositoryError, type ReviewRepository, type WeeklyReviewPatch } from "@/data/repositories";
import { parseDay } from "@/lib/dates/clock-time";
import { writeAtomic, type LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";

/*
 * Weekly review progress (mirror of src/data/mock/mock-review.ts): one row per week, field-level upserts so
 * "Save & exit" and Finish never drop each other's fields. The save reads the stored row INSIDE its transaction, so
 * two connections saving different fields of one week both survive. Reflection text is private: the outbox payload
 * is `{ week, rev }` only; a syncer reads the row by entityId.
 */

export const MAX_REVIEW_WINS = 5;
export const MAX_REVIEW_PRIORITIES = 3;
/** The API stores the three answers in one reflection of at most 10 000 characters. */
const MAX_TEXT = 10_000;
const STEPS: readonly ReviewStep[] = ["wins", "carry", "goals", "plan", "reflect"];

export interface ReviewRow {
  /** The week's first day, "YYYY-MM-DD". */
  id: string;
  rev: number;
  /** Epoch ms of the last local write. */
  updatedAt: number;
  review: WeeklyReview;
}

export const reviewTable = (db: LocalDb): Table<ReviewRow, string> => db.table("reviewWeekly");

const invalid = (message: string) => new RepositoryError("invalid", message);

function validate(week: string, patch: WeeklyReviewPatch): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || parseDay(week) === null) throw invalid(`Bad week "${week}"`);
  if ((patch.wins?.length ?? 0) > MAX_REVIEW_WINS) throw invalid("At most 5 wins");
  if ((patch.priorities?.length ?? 0) > MAX_REVIEW_PRIORITIES) throw invalid("At most 3 priorities");
  if (patch.step !== undefined && !STEPS.includes(patch.step)) throw invalid("Unknown review step");
  for (const key of ["wentWell", "slipped", "change"] as const) {
    const value = patch[key];
    if (value !== undefined && (typeof value !== "string" || value.length > MAX_TEXT)) throw invalid("Reflection is too long");
  }
}

function blank(week: string, now: string): WeeklyReview {
  return { week, step: "wins", wins: [], priorities: [], routes: {}, wentWell: "", slipped: "", change: "", completedAt: null, updatedAt: now };
}

export function createLocalReview(db: LocalDb, ctx: LocalRepoContext): ReviewRepository {
  return {
    async get(week) {
      const row = await reviewTable(db).get(week);
      return row ? structuredClone(row.review) : null;
    },

    async save(week, patch: WeeklyReviewPatch) {
      validate(week, patch);
      const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      // Values come from the clock before the transaction: nothing but Dexie is awaited inside it.
      const now = ctx.now();
      const at = ctx.clock();
      return writeAtomic(db, [reviewTable(db)], async (_tx, emit) => {
        const existing = await reviewTable(db).get(week);
        const review: WeeklyReview = { ...(existing?.review ?? blank(week, now)), ...structuredClone(defined), week, updatedAt: now };
        const rev = (existing?.rev ?? 0) + 1;
        await reviewTable(db).put({ id: week, rev, updatedAt: at, review });
        emit({
          entityType: "weeklyReview",
          entityId: week,
          op: existing ? "update" : "create",
          ...(existing ? { baseRev: existing.rev } : {}),
          payload: { week, rev },
        });
        return structuredClone(review);
      });
    },
  };
}

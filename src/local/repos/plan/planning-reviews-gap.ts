import type { RequestInitFor, ResponseData } from "@/api/client";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { decodeReview, encodeReview } from "@/data/api/api-review-repository";
import type { WeeklyReview } from "@/data/domain";
import { diffDays, parseDay, weekdayOfDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { reviewTable, MAX_REVIEW_PRIORITIES, MAX_REVIEW_WINS, type ReviewRow } from "../insights/review-repo";
import type { LocalRepoContext } from "../shared/context";
import { bad, guarded, ifMatch, missing, page, stale } from "./calendar-gap";
import { transact } from "./rows";
import { createLocalWorkingHoursRepository } from "./working-hours-repo";

/*
 * Weekly review history for the Planning screen: the `/planning/reviews` members of the HTTP-shaped `personalGap`
 * client, served over the SAME `reviewWeekly` rows the Review screen writes (repos/insights/review-repo.ts), so the
 * two screens always show one data set. As online (data/api/api-review-repository.ts) the DTO's `reflection` is the
 * review encoded with `encodeReview` (three answers + the "Planner data" line), and a reflection saved here is decoded
 * back into the review fields. The DTO id is the week's first day (the row's primary key); `createdAt` is the last
 * local write (the row keeps no creation instant).
 *
 * Local limits, on purpose: only WEEKLY reviews exist (the screens never write MORNING / EVENING ones: listing them is
 * empty, creating one refuses); a deleted review is gone, with no undo (the API has none either) and a week saved again
 * starts at revision 1. The outbox payload is `{ week, rev }` only: the reflection text never leaves its row.
 */

type ReviewDto = ResponseData<"/api/v1/planning/reviews/{id}", "get">;
type Fields = Omit<WeeklyReview, "week" | "updatedAt">;

const MAX_REFLECTION = 10_000;
const MAX_RANGE_DAYS = 366;
const ENTITY = "weeklyReview";
const LOCAL_ID = "local";

const isoOf = (ms: number) => new Date(ms).toISOString();

export function createLocalPlanningReviews(db: LocalDb, ctx: LocalRepoContext) {
  const hours = createLocalWorkingHoursRepository(db, ctx);

  async function toDto(row: ReviewRow): Promise<ReviewDto> {
    const { week: _week, updatedAt: _updatedAt, ...fields } = row.review;
    const state = await hours.get();
    return {
      id: row.id,
      spaceId: LOCAL_ID,
      createdByUserId: LOCAL_ID,
      revision: row.rev,
      createdAt: isoOf(row.updatedAt),
      updatedAt: isoOf(row.updatedAt),
      kind: "WEEKLY",
      localDate: row.id,
      reflection: encodeReview(fields),
      timezone: state.timezone,
      firstDayOfWeek: state.firstDayOfWeek,
    };
  }

  /** A reflection as review fields; refuses what the Review screen could never have saved. */
  function fieldsOf(reflection: unknown): Fields {
    if (typeof reflection !== "string" || reflection.length > MAX_REFLECTION) throw bad();
    const fields = decodeReview(reflection);
    if (fields.wins.length > MAX_REVIEW_WINS || fields.priorities.length > MAX_REVIEW_PRIORITIES) throw bad();
    return fields;
  }

  const planning = {
    getReviews: guarded(async (init: RequestInitFor<"/api/v1/planning/reviews", "get">) => {
      const { kind, from, to } = init.query ?? {};
      if ((from === undefined) !== (to === undefined)) throw bad();
      if (from !== undefined && to !== undefined) {
        if (parseDay(from) === null || parseDay(to) === null || to < from || diffDays(from, to) > MAX_RANGE_DAYS) throw bad();
      }
      // Daily reviews cannot exist offline (nothing writes them), so their list is honestly empty.
      if (kind && kind !== "WEEKLY") return page<ReviewDto>([], init.query);
      const rows = (await reviewTable(db).toArray())
        .filter((row) => (from === undefined || row.id >= from) && (to === undefined || row.id <= to))
        .sort((a, b) => (a.id < b.id ? 1 : -1));
      return page(await Promise.all(rows.map(toDto)), init.query);
    }),

    getReviewsById: guarded(async (init: RequestInitFor<"/api/v1/planning/reviews/{id}", "get">) => {
      const row = await reviewTable(db).get(init.path.id);
      if (!row) throw missing();
      return toDto(row);
    }),

    createReviews: guarded(async (init: RequestInitFor<"/api/v1/planning/reviews", "post">) => {
      const { kind, localDate } = init.body;
      if (kind !== "WEEKLY") throw new LocalUnavailableError("planning-daily-reviews");
      if (typeof localDate !== "string" || parseDay(localDate) === null) throw bad();
      const fields = fieldsOf(init.body.reflection);
      // A weekly review is keyed by the week's first day, the account's saved week start.
      if (weekdayOfDay(localDate) !== (await hours.get()).firstDayOfWeek) throw bad();
      const now = ctx.now();
      const at = ctx.clock();
      const row = await transact(db, [reviewTable(db)], async (emit) => {
        if (await reviewTable(db).get(localDate)) throw stale();
        const created: ReviewRow = { id: localDate, rev: 1, updatedAt: at, review: { ...fields, week: localDate, updatedAt: now } };
        await reviewTable(db).add(created);
        emit({ entityType: ENTITY, entityId: localDate, op: "create", payload: { week: localDate, rev: 1 } });
        return created;
      });
      return toDto(row);
    }),

    updateReviewsById: guarded(async (init: RequestInitFor<"/api/v1/planning/reviews/{id}", "patch">) => {
      const expected = ifMatch(init.header);
      const fields = fieldsOf(init.body.reflection);
      const now = ctx.now();
      const at = ctx.clock();
      const row = await transact(db, [reviewTable(db)], async (emit) => {
        const before = await reviewTable(db).get(init.path.id);
        if (!before) throw missing();
        if (before.rev !== expected) throw stale();
        const next: ReviewRow = { id: before.id, rev: before.rev + 1, updatedAt: at, review: { ...fields, week: before.id, updatedAt: now } };
        await reviewTable(db).put(next);
        emit({ entityType: ENTITY, entityId: next.id, op: "update", baseRev: before.rev, payload: { week: next.id, rev: next.rev } });
        return next;
      });
      return toDto(row);
    }),

    removeReviewsById: guarded(async (init: RequestInitFor<"/api/v1/planning/reviews/{id}", "delete">) => {
      const expected = ifMatch(init.header);
      await transact(db, [reviewTable(db)], async (emit) => {
        const before = await reviewTable(db).get(init.path.id);
        if (!before) throw missing();
        if (before.rev !== expected) throw stale();
        await reviewTable(db).delete(before.id);
        emit({ entityType: ENTITY, entityId: before.id, op: "delete", baseRev: before.rev, payload: { week: before.id, rev: before.rev } });
      });
      return undefined;
    }),
  } satisfies Partial<PersonalGapServices["planning"]>;

  return planning;
}

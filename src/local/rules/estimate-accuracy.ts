/*
 * Estimate accuracy, ported from the Backend (insights/domain/estimates.ts, commit in parity fixtures). A task is
 * measured when it has an explicit category, an estimate > 0 and recorded time > 0. Per category
 * ratio = sum actual / sum estimated (2 dp); a row needs >= 3 measured tasks; < 5 measured overall = "collecting".
 * Suggestion: the top row when its ratio >= 1.10, buffer = round((ratio - 1) * 100 / 5) * 5 clamped to 5..100.
 */

const CATEGORIES = ["design", "admin", "writing", "errands"] as const;
export type EstimateCategory = (typeof CATEGORIES)[number];

export interface EstimateSample {
  category: string | null;
  estimatedMinutes: number | null;
  /** Recorded minutes; 0 when none. */
  actualMinutes: number;
}

export const ESTIMATES_NEED = 5;
export const ESTIMATES_PER_CATEGORY = 3;

export interface EstimateRow {
  id: EstimateCategory;
  ratio: number;
  tasks: number;
  estimatedMinutes: number;
  actualMinutes: number;
}

export type EstimateAccuracy =
  | { status: "collecting"; have: number; need: number }
  | {
      status: "ready";
      pattern: {
        id: "estimates";
        categories: EstimateRow[];
        suggestion: { category: EstimateCategory; bufferPercent: number } | null;
        excluded: { uncategorized: number; unestimated: number; untracked: number };
      };
    };

const round2 = (value: number) => Math.round(value * 100) / 100;

export function estimateAccuracy(samples: readonly EstimateSample[]): EstimateAccuracy {
  const excluded = { uncategorized: 0, unestimated: 0, untracked: 0 };
  const sums = new Map<EstimateCategory, { tasks: number; estimatedMinutes: number; actualMinutes: number }>();
  let measured = 0;
  for (const sample of samples) {
    if (!CATEGORIES.includes(sample.category as EstimateCategory)) excluded.uncategorized++;
    else if (!sample.estimatedMinutes) excluded.unestimated++;
    else if (sample.actualMinutes <= 0) excluded.untracked++;
    else {
      measured++;
      const category = sample.category as EstimateCategory;
      const row = sums.get(category) ?? { tasks: 0, estimatedMinutes: 0, actualMinutes: 0 };
      row.tasks++;
      row.estimatedMinutes += sample.estimatedMinutes;
      row.actualMinutes += sample.actualMinutes;
      sums.set(category, row);
    }
  }
  if (measured < ESTIMATES_NEED) return { status: "collecting", have: measured, need: ESTIMATES_NEED };
  const categories: EstimateRow[] = [...sums]
    .filter(([, row]) => row.tasks >= ESTIMATES_PER_CATEGORY)
    .map(([id, row]) => ({ id, ratio: round2(row.actualMinutes / row.estimatedMinutes), ...row }))
    .filter((row) => row.ratio > 0)
    .sort((a, b) => b.ratio - a.ratio || (a.id < b.id ? -1 : 1));
  const top = categories[0];
  return {
    status: "ready",
    pattern: {
      id: "estimates",
      categories,
      suggestion: top && top.ratio >= 1.1 ? { category: top.id, bufferPercent: Math.min(100, Math.max(5, Math.round(((top.ratio - 1) * 100) / 5) * 5)) } : null,
      excluded,
    },
  };
}

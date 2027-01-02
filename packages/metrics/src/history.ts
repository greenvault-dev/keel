// What the next period should look like, judged from earlier comparable periods of the same project.
import type { FailureBase, Result } from "@keel-kit/result";
import { invariant } from "@keel-kit/result/invariant";
import { type Rate, share } from "./rates.ts";

/** Fewer earlier periods than this say too little about how much periods differ. */
export const EXPECTED_MIN_PERIODS = 8;

export interface NotEnoughHistory extends FailureBase<"not_enough_history"> {
  readonly periods: number;
}

/** Counts that a period of `n` usually has: outside both ends together in at most about 1 of 20. */
export interface ExpectedRange {
  readonly low: number;
  readonly high: number;
  readonly n: number;
  /** How many earlier periods it rests on. */
  readonly periods: number;
}

const tooFew = (periods: number): { readonly ok: false; readonly error: NotEnoughHistory } => ({
  ok: false,
  error: {
    kind: "not_enough_history",
    message: `${periods} earlier periods are too few, at least ${EXPECTED_MIN_PERIODS} are needed`,
    periods,
  },
});

/**
 * The share of trust that one more case of the same period adds (0: periods differ only by chance), by the
 * method of moments.
 */
function likeness(history: readonly Rate[], p: number, n: number, squares: number): number {
  const q = history.reduce((sum, r) => sum + (r.k - r.n * p) ** 2 / (r.n * p * (1 - p)), 0);
  const free = history.length - 1;
  const room = n - squares / n - free;
  return room <= 0 ? 0 : Math.min(0.99, Math.max(0, (q - free) / room));
}

/**
 * The counts to expect in a new period of `n`, as a beta-binomial range. It is wider when the history is
 * short and when earlier periods varied more than chance explains. A count below `low` or above `high` is
 * worth a look; `low` of 1 or more means that none at all would be unusual.
 *
 * Pass comparable periods only: the same project, and weekdays with weekdays. Empty periods are ignored.
 */
export function expectedCount(
  history: readonly Rate[],
  n: number,
): Result<ExpectedRange, NotEnoughHistory> {
  invariant(Number.isSafeInteger(n) && n >= 0, `n must be a whole number, but got ${n}`);
  const used = history.filter((r) => share(r) !== undefined);
  const periods = used.length;
  if (periods < EXPECTED_MIN_PERIODS) return tooFew(periods);
  const total = used.reduce((sum, r) => sum + r.n, 0);
  const squares = used.reduce((sum, r) => sum + r.n * r.n, 0);
  // Half a case on each side, so that a history of none does not claim that none is certain.
  const p = (used.reduce((sum, r) => sum + r.k, 0) + 0.5) / (total + 1);
  const rho = likeness(used, p, total, squares);
  // Variance of the new period's own rate: how periods differ, plus how well the history fixes the mean.
  // Periods that are each all or nothing reach 1, where no range is left to compute.
  const unsure = rho * (1 + squares / (total * total)) + (1 - rho) / (total + 2);
  const weight = 1 / Math.min(0.98, unsure) - 1;
  const a = p * weight;
  const b = (1 - p) * weight;
  // The chances of 0, 1, … n follow from each other; start at the top of the curve, where none is lost
  // to rounding, and scale at the end.
  const chances = new Float64Array(n + 1);
  const top = Math.min(n, Math.round(n * p));
  const up = (x: number): number => ((n - x) / (x + 1)) * ((a + x) / (b + n - x - 1));
  chances[top] = 1;
  for (let x = top; x < n; x++) chances[x + 1] = (chances[x] ?? 0) * up(x);
  for (let x = top; x > 0; x--) chances[x - 1] = (chances[x] ?? 0) / up(x - 1);
  const tail = chances.reduce((sum, c) => sum + c, 0) * 0.025;
  let low = 0;
  for (let sum = chances[0] ?? 0; sum <= tail; sum += chances[low] ?? 0) low++;
  let high = n;
  for (let sum = chances[n] ?? 0; sum <= tail; sum += chances[high] ?? 0) high--;
  return { ok: true, value: { low, high, n, periods } };
}

export interface ExpectedSpread {
  readonly low: number;
  readonly high: number;
  readonly periods: number;
  /** How often a new period falls outside by chance alone. */
  readonly outsideByChance: number;
}

/**
 * The range of one value per earlier period, such as the median wait of each week. The history's own
 * smallest and largest value, so it assumes nothing about how the values are distributed.
 */
export function expectedValue(
  history: readonly number[],
): Result<ExpectedSpread, NotEnoughHistory> {
  const periods = history.length;
  if (periods < EXPECTED_MIN_PERIODS) return tooFew(periods);
  return {
    ok: true,
    value: {
      low: Math.min(...history),
      high: Math.max(...history),
      periods,
      outsideByChance: 2 / (periods + 1),
    },
  };
}

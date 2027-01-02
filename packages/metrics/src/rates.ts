// Rates and their comparison, in closed form: Wilson's interval for one rate, Newcombe's for a difference,
// Fisher's exact test for the decision and Holm's correction when several comparisons are read together.
import { invariant } from "@keel-kit/result/invariant";

/** `k` of `n`: whole numbers with `0 <= k <= n`. `n: 0` is a valid count that has no percentage. */
export interface Rate {
  readonly k: number;
  readonly n: number;
  /** What `n` counts, in the project's own words. A rate says little without it. */
  readonly base?: string;
}

/** Both ends belong to the interval. */
export interface Interval {
  readonly low: number;
  readonly high: number;
}

/** The 97.5 % point of the normal distribution: every interval here covers 95 %. */
const Z = 1.959963984540054;

function check({ k, n }: Rate): void {
  const ok = Number.isSafeInteger(k) && Number.isSafeInteger(n) && k >= 0 && k <= n;
  invariant(ok, `a rate needs whole numbers with 0 <= k <= n, but got ${k} of ${n}`);
}

/** `k / n` between 0 and 1. Undefined for an empty base, which has no share. */
export function share(rate: Rate): number | undefined {
  check(rate);
  return rate.n === 0 ? undefined : rate.k / rate.n;
}

/** Wilson's 95 % interval of a share. It stays inside 0 to 1 and holds for small bases. */
export function rateInterval(rate: Rate): Interval | undefined {
  const p = share(rate);
  if (p === undefined) return undefined;
  const { k, n } = rate;
  const z2 = Z * Z;
  const middle = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  // Exact at the ends, where rounding would leave a hair's breadth.
  return { low: k === 0 ? 0 : middle - half, high: k === n ? 1 : middle + half };
}

/** `now - before` with Newcombe's 95 % interval, both as shares: 0.1 is ten percentage points. */
export interface Difference extends Interval {
  readonly by: number;
}

export function rateDifference(now: Rate, before: Rate): Difference | undefined {
  const p = share(now);
  const q = share(before);
  const a = rateInterval(now);
  const b = rateInterval(before);
  if (p === undefined || q === undefined || !a || !b) return undefined;
  return {
    by: p - q,
    low: p - q - Math.hypot(p - a.low, b.high - q),
    high: p - q + Math.hypot(a.high - p, q - b.low),
  };
}

/** ln(0!), ln(1!), … ln(n!). */
function logFactorials(n: number): Float64Array {
  const out = new Float64Array(n + 1);
  for (let i = 2; i <= n; i++) out[i] = (out[i - 1] ?? 0) + Math.log(i);
  return out;
}

/**
 * Fisher's exact test, two-sided: how likely a difference at least this unusual is when both rates come
 * from the same source. 1 when either base is empty. Exact for small counts.
 */
export function fisherExact(a: Rate, b: Rate): number {
  check(a);
  check(b);
  const n = a.n + b.n;
  const k = a.k + b.k;
  const f = logFactorials(n);
  const choose = (m: number, r: number): number => (f[m] ?? 0) - (f[r] ?? 0) - (f[m - r] ?? 0);
  const chance = (x: number): number => choose(a.n, x) + choose(b.n, k - x) - choose(n, k);
  // Tables as likely as the observed one count; the margin absorbs rounding between mirrored tables.
  const limit = chance(a.k) + 1e-7;
  let p = 0;
  for (let x = Math.max(0, k - b.n); x <= Math.min(k, a.n); x++) {
    const c = chance(x);
    if (c <= limit) p += Math.exp(c);
  }
  return Math.min(1, p);
}

/** Holm's correction: the p-values of comparisons that are read together, in the order given. */
export function holm(ps: readonly number[]): readonly number[] {
  const out = ps.map(() => 1);
  let floor = 0;
  ps.map((p, at) => ({ p, at }))
    .toSorted((a, b) => a.p - b.p)
    .forEach(({ p, at }, rank) => {
      floor = Math.max(floor, Math.min(1, p * (ps.length - rank)));
      out[at] = floor;
    });
  return out;
}

export interface Comparison {
  /** The two rates compared. */
  readonly now: Rate;
  readonly before: Rate;
  /** Undefined when one of the bases is empty. The interval is for this comparison alone. */
  readonly difference: Difference | undefined;
  /** Fisher's p-value after Holm's correction. Undefined when one of the bases is empty. */
  readonly p: number | undefined;
  /** How many comparisons the correction covers: those of the call that have an answer. */
  readonly comparisons: number;
  /** The one answer: whether the change is distinguishable from chance. Undefined when nobody can say. */
  readonly distinguishable: boolean | undefined;
}

/** A change is distinguishable when its corrected p-value is below this. */
export const CHANGE_LIMIT = 0.05;

/**
 * Compares pairs of rates that are read together. Pass every pair a reader sees side by side in one call:
 * of twenty unchanged rates compared one by one, one looks changed by chance.
 *
 * Every case must stand for itself. Several replies of one conversation resemble each other, and counted one
 * by one they make chance look like a change. Count conversations instead.
 *
 * Not distinguishable does not mean unchanged. The interval shows how large a change could still be. It
 * can lie clear of zero beside a "no": the answer covers all comparisons, and Fisher's test is the more
 * cautious of the two methods also for a single one.
 */
export function compareRates(
  pairs: readonly { readonly now: Rate; readonly before: Rate }[],
): readonly Comparison[] {
  const raw = pairs.map(({ now, before }) =>
    now.n === 0 || before.n === 0 ? undefined : fisherExact(now, before),
  );
  const corrected = holm(raw.filter((p) => p !== undefined));
  let next = 0;
  return pairs.map(({ now, before }, i) => {
    const p = raw[i] === undefined ? undefined : corrected[next++];
    return {
      now,
      before,
      difference: rateDifference(now, before),
      p,
      comparisons: corrected.length,
      distinguishable: p === undefined ? undefined : p < CHANGE_LIMIT,
    };
  });
}

/** One cell of a table of rates: the numbers a reader needs to judge it. */
export interface RateCell {
  readonly rate: Rate;
  readonly share: number | undefined;
  readonly interval: Interval | undefined;
  /** Against the reference cell of the same row. Absent on the reference itself. */
  readonly comparison?: Comparison;
}

/**
 * Rows of measures by columns of groups, such as versions. Every cell is compared with the group in column
 * `against`, and all comparisons of the table are corrected together.
 */
export function rateTable(
  rows: readonly (readonly Rate[])[],
  against = 0,
): readonly (readonly RateCell[])[] {
  const pairs = rows.flatMap((row) => {
    const before = row[against];
    invariant(before !== undefined, `rateTable: a row has no rate in column ${against}`);
    return row.filter((_, i) => i !== against).map((now) => ({ now, before }));
  });
  const comparisons = compareRates(pairs);
  let next = 0;
  return rows.map((row) =>
    row.map((rate, i): RateCell => {
      const comparison = i === against ? undefined : comparisons[next++];
      const cell = { rate, share: share(rate), interval: rateInterval(rate) };
      return comparison === undefined ? cell : { ...cell, comparison };
    }),
  );
}

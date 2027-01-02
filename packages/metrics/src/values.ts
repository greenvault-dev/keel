// Measured values, such as seconds of waiting. Spreads and shares within a limit, never a mean alone.
import { invariant } from "@keel-kit/result/invariant";
import type { Rate } from "./rates.ts";

const numbers = (values: readonly number[]): void => {
  const at = values.findIndex((v) => Number.isNaN(v));
  invariant(at < 0, `a measured value is a number, but value ${at} is NaN`);
};

/** The value that the share `p` of all values does not exceed, interpolated. Undefined without values. */
export function percentile(values: readonly number[], p: number): number | undefined {
  invariant(p >= 0 && p <= 1, `a percentile is between 0 and 1, but got ${p}`);
  numbers(values);
  const sorted = values.toSorted((a, b) => a - b);
  const at = p * (sorted.length - 1);
  const low = sorted[Math.floor(at)];
  const high = sorted[Math.ceil(at)];
  if (low === undefined || high === undefined) return undefined;
  // Equal neighbours also cover two values of Infinity, whose difference is not a number.
  return low === high ? low : low + (high - low) * (at - Math.floor(at));
}

export interface Spread {
  readonly n: number;
  readonly median: number;
  readonly p90: number;
  readonly max: number;
}

/** How a set of values is spread. Undefined without values. */
export function spread(values: readonly number[]): Spread | undefined {
  const median = percentile(values, 0.5);
  const p90 = percentile(values, 0.9);
  const max = percentile(values, 1);
  if (median === undefined || p90 === undefined || max === undefined) return undefined;
  return { n: values.length, median, p90, max };
}

/**
 * How many of the values are at most `limit`. `base` says what was measured. Values of one conversation
 * resemble each other: to compare such rates, count conversations instead.
 */
export function shareWithin(values: readonly number[], limit: number, base?: string): Rate {
  numbers(values);
  const k = values.filter((v) => v <= limit).length;
  return base === undefined ? { k, n: values.length } : { k, n: values.length, base };
}

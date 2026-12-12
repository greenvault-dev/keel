import { assertNever, invariant } from "@keel-kit/result";
import { type Random, randomInt } from "./random.ts";

// randomInt draws below 2^48, so a jittered ceiling stays under it.
const MAX_DELAY_LIMIT = 2 ** 48;

/** How long to wait before each retry. */
export interface BackoffPolicy {
  /** The ceiling of the first delay. */
  baseMs: number;
  /** No delay exceeds this. Below 2^48 ms. */
  maxMs: number;
  /** Growth of the ceiling per attempt. Default 2. */
  factor?: number;
  /** full: anywhere in [0, ceiling]; equal: in [ceiling/2, ceiling]; none: the ceiling. */
  jitter: "full" | "equal" | "none";
  /**
   * The number of calls allowed in all, the first included: 4 allows four calls, so three retries. A
   * whole number >= 1; a policy that allows no call is a bug. Default: no limit.
   */
  maxAttempts?: number;
}

/** Throws for a policy no caller can mean: a malformed delay range or factor, or a maxAttempts below 1. */
export function checkBackoffPolicy(p: BackoffPolicy): void {
  const factor = p.factor ?? 2;
  invariant(
    Number.isFinite(p.baseMs) && p.baseMs >= 0 && p.maxMs >= p.baseMs && p.maxMs < MAX_DELAY_LIMIT,
    "backoff needs 0 <= baseMs <= maxMs < 2^48",
  );
  invariant(Number.isFinite(factor) && factor >= 1, "backoff factor must be finite and >= 1");
  invariant(
    p.maxAttempts === undefined || (Number.isSafeInteger(p.maxAttempts) && p.maxAttempts >= 1),
    "backoff maxAttempts is a whole number >= 1",
  );
}

/**
 * The delay in whole milliseconds before retry number `attempt` (1-based), or null when that retry
 * would make more than maxAttempts calls: retry n is call n + 1. The ceiling is
 * `min(maxMs, baseMs * factor^(attempt - 1))`; jitter draws from `random`.
 */
export function backoffDelay(p: BackoffPolicy, attempt: number, random: Random): number | null {
  const factor = p.factor ?? 2;
  invariant(
    Number.isSafeInteger(attempt) && attempt >= 1,
    "backoff attempt is a whole number >= 1",
  );
  checkBackoffPolicy(p);
  if (p.maxAttempts !== undefined && attempt >= p.maxAttempts) return null;
  // baseMs 0 is checked first: 0 * factor^n is NaN once factor^n overflows to Infinity.
  const ceiling =
    p.baseMs === 0 ? 0 : Math.floor(Math.min(p.maxMs, p.baseMs * factor ** (attempt - 1)));
  switch (p.jitter) {
    case "none":
      return ceiling;
    case "full":
      return randomInt(random, ceiling + 1);
    case "equal": {
      const low = Math.ceil(ceiling / 2);
      return low + randomInt(random, ceiling - low + 1);
    }
    default:
      return assertNever(p.jitter, "backoff jitter");
  }
}

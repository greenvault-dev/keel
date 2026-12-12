// The rate limiter's test double: the one real memoryRateLimiter, composed with a fake clock that the test
// moves. It is not a second limiter; it only wires the two together.
import { memoryRateLimiter, type RateLimiter, type WhenFull } from "../rate-limiter.ts";
import { type FakeClock, fakeClock } from "./clock.ts";

export interface FakeRateLimiterOptions {
  /** The clock the limiter reads; default a fresh fakeClock() at 0. Pass one to share time with other fakes. */
  readonly clock?: FakeClock;
  /** How many rule and key pairs are tracked at once; default 1000. */
  readonly maxKeys?: number;
  /** What a full limiter does with a take that needs a new pair; default "deny". */
  readonly whenFull?: WhenFull;
}

/** A RateLimiter whose time moves only when the test moves `clock`. */
export interface FakeRateLimiter extends RateLimiter {
  readonly clock: FakeClock;
}

/**
 * memoryRateLimiter on a fake clock: `await limiter.clock.advance(ms)` lets a window pass. Each call returns
 * an independent limiter.
 */
export function fakeRateLimiter(o?: FakeRateLimiterOptions): FakeRateLimiter {
  const clock = o?.clock ?? fakeClock();
  const limiter = memoryRateLimiter({
    maxKeys: o?.maxKeys ?? 1_000,
    whenFull: o?.whenFull ?? "deny",
    clock,
  });
  return {
    take: (rules) => limiter.take(rules),
    refund: (ticket) => limiter.refund(ticket),
    clock,
  };
}

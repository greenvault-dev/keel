// How much may happen per time window. Unlike Limiter, which bounds how much runs at once, a
// RateLimiter counts what started within a sliding window, finished or not.
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import type { Clock } from "./clock.ts";
import { type AbortedFailure, abortedFailure, sleep } from "./timeout.ts";

/** At most `limit` takes per `key` within any `windowMs`. `name` tells rules apart and is reported. */
export interface LimitRule {
  readonly name: string;
  readonly key: string;
  /** A whole number >= 1. */
  readonly limit: number;
  /** A finite number > 0. */
  readonly windowMs: number;
}

export const RateLimiterFailures: Failures<{
  rate_limited: { rule: string; retryAfterMs: number };
}> = defineFailures({
  rate_limited: z.object({ rule: z.string(), retryAfterMs: z.number() }),
});
export type RateLimiterFailure = FailureOf<typeof RateLimiterFailures>;

/** Proof of one granted take, for an exact refund. */
export interface LimitTicket {
  readonly id: string;
  readonly rules: readonly LimitRule[];
}

/**
 * Counts takes per rule and key. One take is atomic: it gets a slot in every rule or in none.
 * `rate_limited` names the refusing rule with the longest wait; retryAfterMs is how long until it has a
 * slot again, and without other takes the instant it names never moves later.
 */
export interface RateLimiter {
  take(rules: readonly LimitRule[]): Promise<Result<LimitTicket, RateLimiterFailure>>;
  /** Gives back exactly the slots of the ticket, once; a second refund or an expired slot is a no-op. */
  refund(ticket: LimitTicket): Promise<void>;
}

/** What a full memory limiter does with a take that needs a new key: refuse it, or forget the least recently used key. */
export const WHEN_FULL = ["deny", "evict-oldest"] as const;
export type WhenFull = (typeof WHEN_FULL)[number];

export interface MemoryRateLimiterOptions {
  /** How many rule and key pairs are tracked at once; a whole number >= 1. */
  readonly maxKeys: number;
  readonly whenFull: WhenFull;
  readonly clock: Pick<Clock, "now">;
}

interface Entry {
  readonly at: number;
  readonly id: number;
}
interface Bucket {
  windowMs: number;
  readonly entries: Entry[];
}

const bucketKey = (r: LimitRule): string => `${r.name}\u0000${r.key}`;

function checkRule(r: LimitRule): void {
  invariant(
    Number.isSafeInteger(r.limit) && r.limit >= 1,
    "a limit rule's limit is a whole number >= 1",
  );
  invariant(
    Number.isFinite(r.windowMs) && r.windowMs > 0,
    "a limit rule's windowMs is a finite number > 0",
  );
}

const limited = (rule: string, retryAfterMs: number): Result<never, RateLimiterFailure> =>
  err(
    RateLimiterFailures.make("rate_limited", `rule ${rule} allows no more takes for now`, {
      rule,
      retryAfterMs,
    }),
  );

/**
 * A single-process RateLimiter over sliding windows, on the given clock. Memory is bounded by maxKeys
 * rule and key pairs; a pair whose window has emptied is forgotten. When full, `deny` refuses a take
 * that needs a new pair until one empties, and `evict-oldest` forgets the pair taken from least recently.
 */
export function memoryRateLimiter(o: MemoryRateLimiterOptions): RateLimiter {
  invariant(
    Number.isSafeInteger(o.maxKeys) && o.maxKeys >= 1,
    "rate limiter maxKeys is a whole number >= 1",
  );
  const { clock, maxKeys, whenFull } = o;
  // Map order is least recently taken first.
  const buckets = new Map<string, Bucket>();
  const issued = new WeakMap<LimitTicket, number>();
  let nextId = 0;

  const prune = (key: string, b: Bucket, now: number): boolean => {
    let expired = 0;
    while (expired < b.entries.length && (b.entries[expired]?.at ?? 0) + b.windowMs <= now) {
      expired += 1;
    }
    if (expired > 0) b.entries.splice(0, expired);
    if (b.entries.length > 0) return true;
    buckets.delete(key);
    return false;
  };
  const emptiesIn = (b: Bucket, now: number): number =>
    (b.entries.at(-1)?.at ?? now) + b.windowMs - now;

  const take = (rules: readonly LimitRule[]): Result<LimitTicket, RateLimiterFailure> => {
    const now = clock.now();
    const keys = rules.map(bucketKey);
    invariant(new Set(keys).size === keys.length, "a take names each rule and key once");
    invariant(rules.length <= maxKeys, "a take needs at most maxKeys rules");
    let refusal: { rule: string; retryAfterMs: number } | undefined;
    let fresh = 0;
    rules.forEach((rule, i) => {
      checkRule(rule);
      const key = keys[i] ?? "";
      const b = buckets.get(key);
      if (b !== undefined) b.windowMs = rule.windowMs;
      if (b === undefined || !prune(key, b, now)) {
        fresh += 1;
        return;
      }
      const over = b.entries.length - rule.limit;
      if (over < 0) return;
      // The slot frees when the entry `over` places from the oldest leaves the window.
      const retryAfterMs = (b.entries[over]?.at ?? now) + rule.windowMs - now;
      if (refusal === undefined || retryAfterMs > refusal.retryAfterMs) {
        refusal = { rule: rule.name, retryAfterMs };
      }
    });
    if (refusal !== undefined) return limited(refusal.rule, refusal.retryAfterMs);
    const need = buckets.size + fresh - maxKeys;
    if (need > 0) {
      const own = new Set(keys);
      for (const [key, b] of buckets) if (!own.has(key)) prune(key, b, now);
      const still = buckets.size + fresh - maxKeys;
      if (still > 0) {
        const others = [...buckets].filter(([key]) => !own.has(key));
        if (whenFull === "deny") {
          const waits = others.map(([, b]) => emptiesIn(b, now)).toSorted((a, b) => a - b);
          const firstFresh = rules.find((_, i) => !buckets.has(keys[i] ?? ""));
          return limited(firstFresh?.name ?? "", waits[still - 1] ?? 0);
        }
        for (const [key] of others.slice(0, still)) buckets.delete(key);
      }
    }
    const id = nextId++;
    keys.forEach((key, i) => {
      const b = buckets.get(key) ?? { windowMs: rules[i]?.windowMs ?? 0, entries: [] };
      b.entries.push({ at: now, id });
      buckets.delete(key);
      buckets.set(key, b);
    });
    const ticket: LimitTicket = { id: String(id), rules: rules.map((r) => ({ ...r })) };
    issued.set(ticket, id);
    return ok(ticket);
  };

  return {
    take: async (rules) => take(rules),
    async refund(ticket) {
      const id = issued.get(ticket);
      if (id === undefined) return;
      issued.delete(ticket);
      for (const rule of ticket.rules) {
        const key = bucketKey(rule);
        const b = buckets.get(key);
        if (b === undefined) continue;
        const at = b.entries.findIndex((e) => e.id === id);
        if (at >= 0) b.entries.splice(at, 1);
        if (b.entries.length === 0) buckets.delete(key);
      }
    },
  };
}

export interface WaitForSlotOptions {
  readonly clock: Clock;
  /** Ends the wait with `aborted`. */
  readonly signal?: AbortSignal;
  /** The longest total wait. Past it the last `rate_limited` is returned. Default: no bound. */
  readonly maxWaitMs?: number;
}

/**
 * Takes a slot for an outbound call, waiting while the limiter refuses: on `rate_limited` it sleeps
 * retryAfterMs on the clock and takes again. Returns `rate_limited` at once when the next slot lies
 * past maxWaitMs from the start, and `aborted` when the signal ends a wait.
 */
export async function waitForSlot(
  limiter: RateLimiter,
  rules: readonly LimitRule[],
  o: WaitForSlotOptions,
): Promise<Result<LimitTicket, RateLimiterFailure | AbortedFailure>> {
  const { clock, signal } = o;
  const maxWaitMs = o.maxWaitMs ?? Number.POSITIVE_INFINITY;
  invariant(maxWaitMs >= 0, "waitForSlot maxWaitMs is a number >= 0");
  if (signal?.aborted === true) return err(abortedFailure());
  const start = clock.now();
  for (;;) {
    const taken = await limiter.take(rules);
    if (taken.ok) return taken;
    const wait = taken.error.retryAfterMs;
    if (clock.now() - start + wait > maxWaitMs) return taken;
    const slept = await sleep(wait, { clock, ...(signal === undefined ? {} : { signal }) });
    if (!slept.ok) return slept;
  }
}

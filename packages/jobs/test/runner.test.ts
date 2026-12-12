import type { Json } from "@keel-kit/base";
import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { type LogLine, memoryLogger } from "@keel-kit/log/testing/logger";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import {
  type HandleResult,
  type JobContext,
  type Leased,
  type LeaseOutcome,
  type LeaseStore,
  type RunLeasesOptions,
  runLeases,
} from "../src/index.ts";
import { memoryLeaseStore } from "../src/testing/lease-store.ts";

interface Started {
  readonly job: Leased;
  readonly ctx: JobContext;
  readonly finish: (r: HandleResult) => void;
  readonly fail: (e: unknown) => void;
}

/** A runner on a fake clock and the memory store; each handler waits until the test finishes it. */
function setup(
  over: Partial<RunLeasesOptions<Json>> = {},
  wrap?: (s: LeaseStore) => LeaseStore,
  clock: FakeClock = fakeClock(),
) {
  const memory = memoryLeaseStore({ clock });
  const settled: [string, LeaseOutcome][] = [];
  const inner = wrap === undefined ? memory : wrap(memory);
  const store: LeaseStore = {
    ...inner,
    settle: async (worker, id, outcome, result) => {
      const held = await inner.settle(worker, id, outcome, result);
      if (held) settled.push([id, outcome]);
      return held;
    },
  };
  const started: Started[] = [];
  const lost: string[] = [];
  let active = 0;
  let maxActive = 0;
  const runner = runLeases<Json>({
    store,
    worker: "w",
    leaseMs: 1_000,
    renewEveryMs: 300,
    pollMs: 100,
    concurrency: 2,
    clock,
    random: seededRandom(1),
    handle: (job, ctx) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const done = Promise.withResolvers<HandleResult>();
      started.push({ job, ctx, finish: done.resolve, fail: done.reject });
      return done.promise.finally(() => {
        active -= 1;
      });
    },
    onLost: (job) => void lost.push(job.id),
    cleanupReaped: async () => true,
    cleanupBackoff: { baseMs: 1_000, maxMs: 10_000, jitter: "none", maxAttempts: 3 },
    ...over,
  });
  return { clock, memory, runner, started, settled, lost, maxActive: () => maxActive };
}

const completes: RunLeasesOptions<Json>["handle"] = async () => ({ outcome: "completed" });
// @ts-expect-error interrupted is the runner's own outcome
const interrupts: RunLeasesOptions<Json>["handle"] = async () => ({ outcome: "interrupted" });

const failing: LeaseStore["renew"] = async () => {
  throw new Error("store down");
};
const hanging: LeaseStore["renew"] = () => new Promise(() => {});
const cut = (): Promise<never> => Promise.reject(new Error("partitioned"));
const never = (): Promise<never> => new Promise(() => {});

/** The `jobs.reap_lost` lines a memory logger saw, as [id, why]. */
const reapLosses = (lines: ReadonlyArray<LogLine>): [unknown, unknown][] =>
  lines.filter((l) => l.event === "jobs.reap_lost").map((l) => [l["id"], l["why"]]);

/** The `jobs.answered_late` lines a memory logger saw, as [step, ms, used, lapsed]. */
const lateAnswers = (lines: ReadonlyArray<LogLine>): unknown[][] =>
  lines
    .filter((l) => l.event === "jobs.answered_late")
    .map((l) => [l["step"], l["ms"], l["used"], l["lapsed"]]);

/**
 * A store call applied at once and answered ms later on the clock, or as many ms as `ms()` says when the
 * call is made; `asked` gets the time of each call.
 */
function lateBy<A extends unknown[], R>(
  clock: FakeClock,
  ms: number | (() => number),
  call: (...args: A) => Promise<R>,
  asked?: number[],
): (...args: A) => Promise<R> {
  return async (...args) => {
    asked?.push(clock.now());
    const lag = typeof ms === "number" ? ms : ms();
    const value = await call(...args);
    return new Promise((resolve) => clock.setTimeout(() => resolve(value), lag));
  };
}

/** A claim or reap that records [time, limit] of each call before passing it on. */
function asking<R>(
  clock: FakeClock,
  asks: [number, number][],
  call: (worker: string, limit: number, leaseMs: number) => Promise<R>,
): (worker: string, limit: number, leaseMs: number) => Promise<R> {
  return (worker, limit, leaseMs) => {
    asks.push([clock.now(), limit]);
    return call(worker, limit, leaseMs);
  };
}

/** The lines a memory logger saw for one event, as [level, ...fields]. */
const linesOf = (lines: ReadonlyArray<LogLine>, event: string, fields: string[]): unknown[][] =>
  lines.filter((l) => l.event === event).map((l) => [l.level, ...fields.map((f) => l[f])]);

/**
 * Wraps a store so every scheduleCleanup is recorded, as [id, nextAt], and every markCleaned that the
 * store accepted, as its id, before they are passed on.
 */
function recording() {
  const scheduled: [string, number | null][] = [];
  const cleaned: string[] = [];
  const wrap = (s: LeaseStore): LeaseStore => ({
    ...s,
    scheduleCleanup: async (worker, id, nextAt) => {
      scheduled.push([id, nextAt]);
      return s.scheduleCleanup(worker, id, nextAt);
    },
    markCleaned: async (worker, id) => {
      const held = await s.markCleaned(worker, id);
      if (held) cleaned.push(id);
      return held;
    },
  });
  return { scheduled, cleaned, wrap };
}

describe("runLeases", () => {
  it("claims, hands the attempt to the handler and settles its outcome", async () => {
    const t = setup();
    const id = t.memory.enqueue({ n: 1 });
    await t.clock.advance(0);
    expect(t.started.map((s) => [s.job.id, s.ctx.attempt])).toEqual([[id, 1]]);
    t.started[0]?.finish({ outcome: "completed", result: { ok: true } });
    await t.clock.advance(0);
    expect(t.settled).toEqual([[id, "completed"]]);
    expect(t.runner.running).toBe(0);
    await t.runner.stop(0);
  });

  it("settles a handler that throws as failed", async () => {
    const t = setup();
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.started[0]?.fail(new Error("boom"));
    await t.clock.advance(0);
    expect(t.settled).toEqual([[id, "failed"]]);
    await t.runner.stop(0);
  });

  it("aborts the signal and reports a lease the store no longer holds, and never settles it", async () => {
    const t = setup({}, (s) => ({ ...s, renew: async () => new Map() }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    const run = t.started[0];
    expect(run?.ctx.signal.aborted).toBe(false);
    await t.clock.advance(300);
    expect(run?.ctx.signal.aborted).toBe(true);
    expect(t.lost).toEqual([id]);
    run?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    expect(t.settled).toEqual([]);
    await t.runner.stop(0);
  });

  it("gives a run up when its last confirmed lease ends, and cleans it up after its handler returns", async () => {
    const cleaned: [string, number][] = [];
    const clock = fakeClock();
    const t = setup(
      {
        // Polls land on renewal ticks (900, 1200), so only the deadline itself can stop the run at 1000.
        pollMs: 300,
        cleanupReaped: async (job) => {
          cleaned.push([job.id, clock.now()]);
          return true;
        },
      },
      (s) => ({ ...s, renew: failing }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(999);
    expect(t.started[0]?.ctx.signal.aborted).toBe(false);
    // The lease claimed at 0 lapses on the store at 1000; the run is given up by then, not a tick later.
    await t.clock.advance(1);
    expect(t.started[0]?.ctx.signal.aborted).toBe(true);
    expect(t.lost).toEqual([id]);
    // The runner's own poll reaps it at 1200, but the handler is still in hand.
    await t.clock.advance(500);
    expect(cleaned).toEqual([]);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    expect(cleaned).toEqual([[id, 1_500]]);
    expect(t.settled).toEqual([]);
    await t.clock.advance(5_000);
    expect(cleaned).toHaveLength(1);
    await t.runner.stop(0);
  });

  it("hands a put-off cleanup back to the store when stop finds its lost handler still running", async () => {
    let calls = 0;
    const { scheduled, wrap } = recording();
    const t = setup(
      {
        cleanupReaped: async () => {
          calls += 1;
          return true;
        },
      },
      (s) => ({ ...wrap(s), renew: failing }),
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(1_000);
    expect(t.lost).toEqual([id]);
    const stopping = t.runner.stop(0);
    await t.clock.advance(0);
    await stopping;
    expect(scheduled).toEqual([[id, 1_000]]);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(5_000);
    expect(calls).toBe(0);
    expect(scheduled).toEqual([[id, 1_000]]);
    expect(t.clock.pending()).toBe(0);
  });

  it("retries a settle that throws for leaseMs, then counts the run as lost", async () => {
    let calls = 0;
    const t = setup({}, (s) => ({
      ...s,
      settle: async () => {
        calls += 1;
        throw new Error("store down");
      },
    }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.started[0]?.finish({ outcome: "completed" });
    // Tried again every pollMs (100), the run renewed meanwhile, until leaseMs after the handler returned.
    await t.clock.advance(999);
    expect(calls).toBe(10);
    expect(t.lost).toEqual([]);
    expect(t.runner.running).toBe(1);
    await t.clock.advance(1);
    expect(t.lost).toEqual([id]);
    expect(t.settled).toEqual([]);
    expect(t.runner.running).toBe(0);
    await t.runner.stop(0);
  });

  it("records a settle that fails while the table is locked, renewing the run until it goes through", async () => {
    const clock = fakeClock();
    const t = setup(
      {},
      (s) => ({
        ...s,
        // A statement timeout cancels every settle until the lock is released at 1400.
        settle: (w, i, out, r) => (clock.now() < 1_400 ? cut() : s.settle(w, i, out, r)),
      }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(500);
    t.started[0]?.finish({ outcome: "completed" });
    // The claim's lease from 0 would lapse at 1000; renewals keep it while the settle is retried.
    await t.clock.advance(899);
    expect(t.settled).toEqual([]);
    await t.clock.advance(1);
    expect(t.settled).toEqual([[id, "completed"]]);
    expect(t.lost).toEqual([]);
    await t.runner.stop(0);
  });

  it("never reports a run as lost when its settle took effect but answers late", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const t = setup(
      { logger },
      (s) => ({
        ...s,
        // Applied at once, answered 2000 ms later.
        settle: async (w, i, out, r) => {
          const held = await s.settle(w, i, out, r);
          return new Promise((resolve) => clock.setTimeout(() => resolve(held), 2_000));
        },
      }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(1_000);
    const events = (): string[] => logger.lines.filter((l) => l["id"] === id).map((l) => l.event);
    // The renewal at 300 no longer finds the run held: settled, or lost; only the answer can tell.
    expect(events()).toContain("jobs.settle_unconfirmed");
    expect(t.runner.running).toBe(0);
    await t.clock.advance(1_000);
    expect(t.settled).toEqual([[id, "completed"]]);
    expect(events()).toContain("jobs.settled");
    expect(t.lost).toEqual([]);
    expect(await t.memory.reapExpired("next", 10, 1_000)).toEqual([]);
    await t.runner.stop(0);
  });

  it("logs one outcome for a run whose retried settle is refused after the first attempt took effect", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const t = setup(
      { logger, callTimeoutMs: 250 },
      (s) => ({ ...s, settle: lateBy(clock, 400, (w, i, out, r) => s.settle(w, i, out, r)) }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.started[0]?.finish({ outcome: "completed" });
    // The first attempt takes effect at 0 and answers at 400. The second, at 250, is refused at once
    // and answers at 650; the renewal at 300 no longer finds the run held.
    await t.clock.advance(1_000);
    expect(t.settled).toEqual([[id, "completed"]]);
    expect(linesOf(logger.lines, "jobs.settled", ["id"])).toEqual([["debug", id]]);
    expect(linesOf(logger.lines, "jobs.settle_failed", ["id"])).toEqual([["warn", id]]);
    expect(logger.lines.filter((l) => l.level === "error")).toEqual([]);
    expect(t.lost).toEqual([]);
    await t.runner.stop(0);
  });

  it("logs failed settle attempts as warnings and the lost outcome as an error", async () => {
    const logger = memoryLogger();
    const t = setup({ logger }, (s) => ({ ...s, settle: cut }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(1_000);
    expect(t.lost).toEqual([id]);
    const attempts = linesOf(logger.lines, "jobs.settle_failed", []);
    expect(attempts.length).toBeGreaterThan(1);
    expect(attempts.every(([level]) => level === "warn")).toBe(true);
    expect(linesOf(logger.lines, "jobs.lease_lost", ["id", "why"])).toEqual([
      ["error", id, "settle"],
    ]);
    await t.runner.stop(0);
  });

  it("logs an interrupted settle that stop could not record as an error", async () => {
    const logger = memoryLogger();
    const t = setup({ logger }, (s) => ({ ...s, settle: never }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    const stopping = t.runner.stop(0);
    await t.clock.advance(300);
    await stopping;
    expect(linesOf(logger.lines, "jobs.settle_unrecorded", ["id", "outcome", "written"])).toEqual([
      ["error", id, "interrupted", "unknown"],
    ]);
  });

  it("logs an unanswered settle as a warning, and as an error only when stop ends with it undecided", async () => {
    const logger = memoryLogger();
    const t = setup({ logger }, (s) => ({ ...s, settle: never }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.started[0]?.finish({ outcome: "completed" });
    // Attempts at 0, 300, 600 and 900, the last timing out at 1200, past leaseMs after the handler
    // returned; then waited on for callTimeoutMs (300) more.
    await t.clock.advance(1_499);
    expect(t.runner.running).toBe(1);
    await t.clock.advance(1);
    expect(t.runner.running).toBe(0);
    expect(linesOf(logger.lines, "jobs.settle_unconfirmed", ["id"])).toEqual([["warn", id]]);
    expect(logger.lines.filter((l) => l.level === "error")).toEqual([]);
    await t.runner.stop(0);
    expect(linesOf(logger.lines, "jobs.settle_unrecorded", ["id", "outcome", "written"])).toEqual([
      ["error", id, "completed", "unknown"],
    ]);
  });

  it("logs the timeout of the claim that finds the store too slow as an error, and of later probes at debug", async () => {
    const logger = memoryLogger();
    const t = setup({ logger }, (s) => ({ ...s, claim: never }));
    t.memory.enqueue(null);
    // The first claim times out at 1000; the probe asked at 1100 times out at 2100.
    await t.clock.advance(2_100);
    expect(linesOf(logger.lines, "jobs.poll_failed", ["step"])).toEqual([
      ["error", "claim"],
      ["debug", "claim"],
    ]);
    expect(linesOf(logger.lines, "jobs.store_too_slow", ["step", "ms"])).toEqual([
      ["warn", "claim", 1_000],
    ]);
    await t.runner.stop(0);
  });

  it("names the runs at risk when a renewal fails, at most 20 of them", async () => {
    const logger = memoryLogger();
    const t = setup({ logger, concurrency: 25 }, (s) => ({ ...s, renew: failing }));
    const ids = Array.from({ length: 25 }, (_, i) => t.memory.enqueue(i));
    await t.clock.advance(300);
    const [line] = logger.lines.filter((l) => l.event === "jobs.renew_failed");
    expect(line?.level).toBe("error");
    expect(line?.["held"]).toBe(25);
    expect(line?.["ids"]).toEqual(ids.slice(0, 20));
    for (const s of t.started) s.finish({ outcome: "completed" });
    await t.runner.stop(0);
  });

  it("logs a renewal still unanswered at the next tick as a warning naming its runs", async () => {
    const logger = memoryLogger();
    const t = setup({ logger }, (s) => ({ ...s, renew: hanging }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(600);
    expect(linesOf(logger.lines, "jobs.renew_failed", ["held", "ids"])).toEqual([
      ["warn", 1, [id]],
    ]);
    t.started[0]?.finish({ outcome: "completed" });
    await t.runner.stop(0);
  });

  it("logs each reaped run at info, with the attempt it had and its cleanup attempts", async () => {
    const logger = memoryLogger();
    const t = setup({ logger });
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(100);
    expect(linesOf(logger.lines, "jobs.reaped", ["id", "attempt", "cleanupAttempts"])).toEqual([
      ["info", id, 1, 0],
    ]);
    await t.runner.stop(0);
  });

  it("logs a cleanup record retried until it goes through as a warning, not an error", async () => {
    const logger = memoryLogger();
    let failNext = true;
    const t = setup({ logger, cleanupReaped: async () => false }, (s) => ({
      ...s,
      scheduleCleanup: (worker, id, nextAt) => {
        if (!failNext) return s.scheduleCleanup(worker, id, nextAt);
        failNext = false;
        return cut();
      },
    }));
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(300);
    expect(linesOf(logger.lines, "jobs.record_cleanup_failed", ["id", "record"])).toEqual([
      ["warn", id, "schedule"],
    ]);
    expect(linesOf(logger.lines, "jobs.cleanup_failed", ["id"])).toEqual([["warn", id]]);
    expect(logger.lines.filter((l) => l.level === "error")).toEqual([]);
    await t.runner.stop(0);
  });

  it("passes a stop request to the handler on the next renewal", async () => {
    const t = setup();
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    t.memory.requestStop(id);
    expect(t.started[0]?.ctx.stopRequested()).toBe(false);
    await t.clock.advance(300);
    expect(t.started[0]?.ctx.stopRequested()).toBe(true);
    t.started[0]?.finish({ outcome: "stopped" });
    await t.clock.advance(0);
    expect(t.settled).toEqual([[id, "stopped"]]);
    await t.runner.stop(0);
  });

  it("never runs more than concurrency handlers, and claims more as runs finish", async () => {
    const t = setup();
    for (let i = 0; i < 5; i += 1) t.memory.enqueue(i);
    await t.clock.advance(500);
    expect(t.started).toHaveLength(2);
    expect(t.runner.running).toBe(2);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    expect(t.started).toHaveLength(3);
    for (let i = 1; i < 5; i += 1) {
      t.started[i]?.finish({ outcome: "completed" });
      await t.clock.advance(0);
    }
    expect(t.settled).toHaveLength(5);
    expect(t.maxActive()).toBe(2);
    await t.runner.stop(0);
  });

  it("polls at once when woken", async () => {
    let wake: (() => void) | undefined;
    const t = setup({
      pollMs: 60_000,
      wake: (fn) => {
        wake = fn;
        return () => {
          wake = undefined;
        };
      },
    });
    await t.clock.advance(0);
    t.memory.enqueue(null);
    wake?.();
    await t.clock.advance(0);
    expect(t.started).toHaveLength(1);
    t.started[0]?.finish({ outcome: "completed" });
    await t.runner.stop(0);
    expect(wake).toBeUndefined();
  });

  it("waits out the grace period on stop, then aborts and settles interrupted", async () => {
    const t = setup();
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    let stopped = false;
    const stopping = t.runner.stop(1_000).then(() => {
      stopped = true;
    });
    t.memory.enqueue(null);
    await t.clock.advance(999);
    expect(stopped).toBe(false);
    expect(t.started[0]?.ctx.signal.aborted).toBe(false);
    expect(t.started).toHaveLength(1);
    await t.clock.advance(1);
    await stopping;
    expect(t.started[0]?.ctx.signal.aborted).toBe(true);
    expect(t.settled).toEqual([[id, "interrupted"]]);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(5_000);
    expect(t.settled).toEqual([[id, "interrupted"]]);
    expect(t.started).toHaveLength(1);
    expect(t.clock.pending()).toBe(0);
  });

  it("ends stop as soon as the last run settles within the grace period", async () => {
    const t = setup();
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    let stopped = false;
    const stopping = t.runner.stop(10_000).then(() => {
      stopped = true;
    });
    await t.clock.advance(500);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    await stopping;
    expect(stopped).toBe(true);
    expect(t.settled).toEqual([[id, "completed"]]);
    expect(t.runner.stop(0)).toBe(t.runner.stop(5));
  });

  it("schedules failed cleanups on the backoff and abandons them after maxAttempts calls", async () => {
    const calls: [number, number][] = [];
    const clock = fakeClock();
    const { scheduled, wrap } = recording();
    const t = setup(
      {
        cleanupReaped: async (job) => {
          calls.push([clock.now(), job.cleanupAttempts]);
          return false;
        },
      },
      wrap,
      clock,
    );
    const id = t.memory.enqueue(null);
    // Another worker claims it before the runner's first poll, then dies: its lease lapses at 100.
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(20_000);
    // Failed call n schedules the next backoffDelay(policy, n) later: 1000, then 2000, then null.
    expect(calls).toEqual([
      [100, 0],
      [1_100, 1],
      [3_100, 2],
    ]);
    // Each failure is persisted; the third makes the policy spent and abandons the cleanup.
    expect(scheduled).toEqual([
      [id, 1_100],
      [id, 3_100],
      [id, null],
    ]);
    await t.runner.stop(0);
  });

  it("records a cleanup still running when stop's grace period ends, and writes nothing after", async () => {
    const gate = Promise.withResolvers<boolean>();
    const signals: AbortSignal[] = [];
    const { scheduled, wrap } = recording();
    const t = setup(
      {
        cleanupReaped: (_job, ctx) => {
          signals.push(ctx.signal);
          return gate.promise;
        },
      },
      wrap,
    );
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(100);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    const stopping = t.runner.stop(0);
    await t.clock.advance(0);
    await stopping;
    expect(signals[0]?.aborted).toBe(true);
    // Recorded as the first failed call: due again one backoff step later, for whoever reaps it.
    expect(scheduled).toEqual([[id, 1_100]]);
    gate.resolve(false);
    await t.clock.advance(1_000);
    expect(scheduled).toEqual([[id, 1_100]]);
    const again = await t.memory.reapExpired("next", 10, 1_000);
    expect(again.map((r) => [r.id, r.cleanupAttempts])).toEqual([[id, 1]]);
    expect(t.clock.pending()).toBe(0);
  });

  it("retries a cleanup record whose write failed on the next poll", async () => {
    let failNext = true;
    const scheduled: [string, number | null][] = [];
    const t = setup({ cleanupReaped: async () => false }, (s) => ({
      ...s,
      scheduleCleanup: async (worker, id, nextAt) => {
        if (failNext) {
          failNext = false;
          throw new Error("store down");
        }
        scheduled.push([id, nextAt]);
        return s.scheduleCleanup(worker, id, nextAt);
      },
    }));
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(100);
    expect(scheduled).toEqual([]);
    await t.clock.advance(100);
    expect(scheduled).toEqual([[id, 1_100]]);
    await t.runner.stop(0);
  });

  it("records a successful cleanup with markCleaned, and the run is never reaped again", async () => {
    let calls = 0;
    const { scheduled, cleaned, wrap } = recording();
    const t = setup(
      {
        cleanupReaped: async () => {
          calls += 1;
          return true;
        },
      },
      wrap,
    );
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(10_000);
    expect(calls).toBe(1);
    expect(cleaned).toEqual([id]);
    expect(scheduled).toEqual([]);
    await t.runner.stop(0);
    await t.clock.advance(10_000);
    expect(await t.memory.reapExpired("next", 10, 1_000)).toEqual([]);
  });

  it("cleans a run whose reaper died between the reap and its outcome, once that reap lapses", async () => {
    const calls: number[] = [];
    const clock = fakeClock();
    const { cleaned, wrap } = recording();
    const t = setup(
      {
        cleanupReaped: async () => {
          calls.push(clock.now());
          return true;
        },
      },
      wrap,
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 50);
    await t.clock.advance(50);
    // Another reaper takes it at 50, between this runner's polls, and dies with nothing recorded.
    const dead = await t.memory.reapExpired("dead", 10, 1_000);
    expect(dead.map((r) => r.id)).toEqual([id]);
    await t.clock.advance(1_000);
    expect(calls).toEqual([]);
    // The dead reap lapses at 1050; this runner's next poll, at 1100, reaps the run and cleans it.
    await t.clock.advance(50);
    expect(calls).toEqual([1_100]);
    expect(cleaned).toEqual([id]);
    expect(await t.memory.markCleaned("dead", id)).toBe(false);
    await t.clock.advance(10_000);
    expect(calls).toEqual([1_100]);
    await t.runner.stop(0);
  });

  it("renews a reap while its cleanup runs, so another runner never cleans the run twice", async () => {
    const clock = fakeClock();
    const gate = Promise.withResolvers<boolean>();
    let calls = 0;
    const { cleaned, wrap } = recording();
    const a = setup(
      {
        cleanupReaped: () => {
          calls += 1;
          return gate.promise;
        },
      },
      wrap,
      clock,
    );
    const b = runLeases<Json>({
      store: a.memory,
      worker: "b",
      leaseMs: 1_000,
      renewEveryMs: 300,
      pollMs: 100,
      concurrency: 2,
      clock,
      random: seededRandom(2),
      handle: completes,
      onLost: () => {},
      cleanupReaped: async () => {
        calls += 1;
        return true;
      },
      cleanupBackoff: { baseMs: 1_000, maxMs: 10_000, jitter: "none", maxAttempts: 3 },
    });
    const id = a.memory.enqueue(null);
    await a.memory.claim("gone", 1, 100);
    await clock.advance(100);
    expect(calls).toBe(1);
    // Five reap leases' worth of time with b polling every 100 ms: a's renewals keep the run its own.
    await clock.advance(5_000);
    expect(calls).toBe(1);
    gate.resolve(true);
    await clock.advance(0);
    expect(cleaned).toEqual([id]);
    await clock.advance(5_000);
    expect(calls).toBe(1);
    await Promise.all([a.runner.stop(0), b.stop(0)]);
  });

  it.each([
    ["throw", failing],
    ["hang", hanging],
  ])(
    "gives a reap up at its deadline when renewals %s, tells its cleanup to stop and records nothing",
    async (_how, renew) => {
      const gate = Promise.withResolvers<boolean>();
      const signals: AbortSignal[] = [];
      const logger = memoryLogger();
      const { scheduled, cleaned, wrap } = recording();
      let taken = false;
      const t = setup(
        {
          logger,
          cleanupReaped: (_job, ctx) => {
            signals.push(ctx.signal);
            return gate.promise;
          },
        },
        (s) => ({
          ...wrap(s),
          renew,
          // Only the first reap goes through, so the run is left to the next reaper once it is given up.
          reapExpired: async (worker, limit, leaseMs) => {
            if (taken) return [];
            const reaped = await s.reapExpired(worker, limit, leaseMs);
            taken = reaped.length > 0;
            return reaped;
          },
        }),
      );
      const id = t.memory.enqueue(null);
      await t.memory.claim("gone", 1, 100);
      // Reaped at 100 for leaseMs 1000: held until 1100 on the runner's clock.
      await t.clock.advance(1_099);
      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(false);
      expect(reapLosses(logger.lines)).toEqual([]);
      await t.clock.advance(1);
      expect(signals[0]?.aborted).toBe(true);
      expect(reapLosses(logger.lines)).toEqual([[id, "deadline"]]);
      // The cleanup ignores its signal and returns true later: nothing is written for the lost reap.
      gate.resolve(true);
      await t.clock.advance(5_000);
      expect(scheduled).toEqual([]);
      expect(cleaned).toEqual([]);
      expect(reapLosses(logger.lines)).toEqual([[id, "deadline"]]);
      const next = await t.memory.reapExpired("next", 10, 1_000);
      expect(next.map((r) => [r.id, r.cleanupAttempts])).toEqual([[id, 0]]);
      await t.runner.stop(0);
      expect(t.clock.pending()).toBe(0);
    },
  );

  it("lets a second runner clean a run only after the first runner's reap was given up", async () => {
    const clock = fakeClock();
    const events: [string, number][] = [];
    const late = Promise.withResolvers<boolean>();
    let partitioned = false;
    let recordsFromA = 0;
    const a = setup(
      {
        cleanupReaped: (_job, ctx) => {
          events.push(["a starts", clock.now()]);
          ctx.signal.addEventListener("abort", () => events.push(["a told to stop", clock.now()]));
          partitioned = true;
          return late.promise;
        },
      },
      (s) => ({
        ...s,
        renew: (w, ids, ms) => (partitioned ? cut() : s.renew(w, ids, ms)),
        reapExpired: (w, l, ms) => (partitioned ? cut() : s.reapExpired(w, l, ms)),
        claim: (w, l, ms) => (partitioned ? cut() : s.claim(w, l, ms)),
        markCleaned: (w, i) => {
          recordsFromA += 1;
          return s.markCleaned(w, i);
        },
        scheduleCleanup: (w, i, n) => {
          recordsFromA += 1;
          return s.scheduleCleanup(w, i, n);
        },
      }),
      clock,
    );
    const { cleaned, wrap } = recording();
    const b = runLeases<Json>({
      store: wrap(a.memory),
      worker: "b",
      leaseMs: 1_000,
      renewEveryMs: 300,
      pollMs: 100,
      concurrency: 2,
      clock,
      random: seededRandom(2),
      handle: completes,
      onLost: () => {},
      cleanupReaped: async () => {
        events.push(["b starts", clock.now()]);
        return true;
      },
      cleanupBackoff: { baseMs: 1_000, maxMs: 10_000, jitter: "none", maxAttempts: 3 },
    });
    const id = a.memory.enqueue(null);
    await a.memory.claim("gone", 1, 100);
    await clock.advance(1_099);
    expect(events).toEqual([["a starts", 100]]);
    await clock.advance(1);
    expect(events).toEqual([
      ["a starts", 100],
      ["a told to stop", 1_100],
      ["b starts", 1_100],
    ]);
    expect(cleaned).toEqual([id]);
    // A's cleanup, which ignored its signal, returns after b's: a writes nothing for the reap it lost.
    late.resolve(true);
    await clock.advance(1_000);
    expect(recordsFromA).toBe(0);
    await Promise.all([a.runner.stop(0), b.stop(0)]);
  });

  it.each(["scheduleCleanup", "settle"] as const)(
    "resolves stop callTimeoutMs after its grace period when %s never answers, and logs what it lost",
    async (which) => {
      const logger = memoryLogger();
      const t = setup(
        {
          logger,
          cleanupReaped: (_job, ctx) =>
            new Promise((resolve) => ctx.signal.addEventListener("abort", () => resolve(false))),
        },
        (s) => ({ ...s, ...(which === "settle" ? { settle: never } : { scheduleCleanup: never }) }),
      );
      const id = t.memory.enqueue(null);
      if (which === "scheduleCleanup") {
        // An orphan whose cleanup is running when stop is called; its record never answers.
        await t.memory.claim("gone", 1, 100);
        await t.clock.advance(100);
      } else await t.clock.advance(0);
      const from = t.clock.now();
      let resolvedAt: number | undefined;
      void t.runner.stop(200).then(() => {
        resolvedAt = t.clock.now();
      });
      // Grace 200, then at most callTimeoutMs (renewEveryMs, 300) for the writes stop makes.
      await t.clock.advance(499);
      expect(resolvedAt).toBeUndefined();
      await t.clock.advance(1);
      expect(resolvedAt).toBe(from + 500);
      const events = logger.lines.filter((l) => l["id"] === id).map((l) => l.event);
      if (which === "settle") expect(events).toContain("jobs.settle_failed");
      else expect(events).toContain("jobs.cleanup_unrecorded");
      expect(t.clock.pending()).toBe(0);
    },
  );

  it("renews afresh on the next tick when one renewal never answers", async () => {
    const logger = memoryLogger();
    let calls = 0;
    const t = setup({ logger }, (s) => ({
      ...s,
      renew: (w, ids, ms) => {
        calls += 1;
        return calls === 2 ? new Promise(() => {}) : s.renew(w, ids, ms);
      },
    }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(0);
    // The renewal at 600 hangs; the tick at 900 counts it as failed and renews again.
    await t.clock.advance(900);
    const failed = logger.lines.filter((l) => l.event === "jobs.renew_failed");
    expect(failed).toHaveLength(1);
    expect(calls).toBe(3);
    // Without that renewal the lease confirmed at 300 would be given up at 1300.
    await t.clock.advance(1_500);
    expect(t.lost).toEqual([]);
    expect(t.started[0]?.ctx.signal.aborted).toBe(false);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    expect(t.settled).toEqual([[id, "completed"]]);
    await t.runner.stop(0);
  });

  it("waits a whole lease for a claim that never answers, claiming nothing else meanwhile, then probes", async () => {
    const logger = memoryLogger();
    let calls = 0;
    const t = setup({ logger }, (s) => ({
      ...s,
      claim: (w, l, ms) => {
        calls += 1;
        return calls === 1 ? new Promise(() => {}) : s.claim(w, l, ms);
      },
    }));
    const id = t.memory.enqueue(null);
    await t.clock.advance(999);
    expect(t.started).toHaveLength(0);
    expect(calls).toBe(1);
    // Nothing it could hand out is usable after leaseMs: it counts as failed and as too slow, so the
    // runner claims again as a probe, one backoff step (pollMs) later.
    await t.clock.advance(1);
    expect(t.started).toHaveLength(0);
    await t.clock.advance(100);
    expect(t.started.map((s) => s.job.id)).toEqual([id]);
    expect(
      logger.lines.filter((l) => l.event === "jobs.poll_failed").map((l) => l["step"]),
    ).toEqual(["claim"]);
    t.started[0]?.finish({ outcome: "completed" });
    await t.runner.stop(0);
  });

  it("uses a claim that answers late while its lease has time left, with one claim in flight", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const asked: number[] = [];
    const t = setup(
      { logger },
      (s) => ({ ...s, claim: lateBy(clock, 500, (w, l, ms) => s.claim(w, l, ms), asked) }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(499);
    expect(t.started).toHaveLength(0);
    // Polls at 100 to 400 found the claim in flight and asked for nothing more.
    expect(asked).toEqual([0]);
    await t.clock.advance(1);
    expect(t.started.map((s) => s.job.id)).toEqual([id]);
    expect(lateAnswers(logger.lines)).toEqual([["claim", 500, 1, 0]]);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    expect(t.settled).toEqual([[id, "completed"]]);
    expect(t.lost).toEqual([]);
    await t.runner.stop(0);
  });

  it("never starts a run whose claim answers with too little of its lease left, and leaves it to lapse", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const cleaned: [string, number][] = [];
    const t = setup(
      {
        logger,
        cleanupReaped: async (job) => {
          cleaned.push([job.id, clock.now()]);
          return true;
        },
      },
      (s) => ({ ...s, claim: lateBy(clock, 800, (w, l, ms) => s.claim(w, l, ms)) }),
      clock,
    );
    const id = t.memory.enqueue(null);
    // Answered at 800 with 200 ms of the lease left, less than one renewal interval (300).
    await t.clock.advance(999);
    expect(t.started).toHaveLength(0);
    expect(lateAnswers(logger.lines)).toEqual([["claim", 800, 0, 1]]);
    await t.clock.advance(1);
    expect(t.started).toHaveLength(0);
    expect(cleaned).toEqual([[id, 1_000]]);
    await t.runner.stop(0);
  });

  it("probes with one run while claims answer too late to use, and claims in full once one is in time", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const asks: [number, number][] = [];
    const cleaned: string[] = [];
    let lag = 800;
    const t = setup(
      {
        logger,
        concurrency: 4,
        cleanupConcurrency: 4,
        cleanupReaped: async (job) => {
          cleaned.push(job.id);
          return true;
        },
      },
      (s) => ({
        ...s,
        claim: lateBy(
          clock,
          () => lag,
          asking(clock, asks, (w, l, ms) => s.claim(w, l, ms)),
        ),
      }),
      clock,
    );
    for (let i = 0; i < 10; i += 1) t.memory.enqueue(i);
    // Each answer comes 800 ms after the ask, past the limit of 700 (leaseMs minus renewEveryMs). The wait
    // before each probe doubles from pollMs (100) up to leaseMs (1000) at most.
    await t.clock.advance(6_000);
    expect(asks).toEqual([
      [0, 1],
      [900, 1],
      [1_900, 1],
      [3_100, 1],
      [4_700, 1],
    ]);
    expect(t.started).toHaveLength(0);
    // Each probe's run lapsed unstarted and went to cleanup: one run per probe.
    expect(cleaned).toHaveLength(5);
    expect(linesOf(logger.lines, "jobs.store_too_slow", ["step", "ms", "limitMs"])).toEqual([
      ["warn", "claim", 800, 700],
    ]);
    const late = linesOf(logger.lines, "jobs.answered_late", []);
    expect(late.filter(([level]) => level === "warn")).toHaveLength(1);
    // The probe at 4700 answered too late at 5500; the next, at 6500, answers in time.
    lag = 0;
    await t.clock.advance(500);
    expect(asks.slice(5)).toEqual([
      [6_500, 1],
      [6_500, 3],
    ]);
    expect(t.started).toHaveLength(4);
    expect(linesOf(logger.lines, "jobs.store_in_time", ["step", "ms", "limitMs"])).toEqual([
      ["warn", "claim", 0, 700],
    ]);
    for (const s of t.started) s.finish({ outcome: "completed" });
    await t.runner.stop(0);
  });

  it("claims one run first, then the rest at once when that claim answers in time", async () => {
    const asks: [number, number][] = [];
    const clock = fakeClock();
    const t = setup(
      { concurrency: 4 },
      (s) => ({ ...s, claim: asking(clock, asks, (w, l, ms) => s.claim(w, l, ms)) }),
      clock,
    );
    for (let i = 0; i < 6; i += 1) t.memory.enqueue(i);
    await t.clock.advance(0);
    expect(asks).toEqual([
      [0, 1],
      [0, 3],
    ]);
    expect(t.started).toHaveLength(4);
    for (const s of t.started) s.finish({ outcome: "completed" });
    await t.runner.stop(0);
  });

  it("probes with one run while reaps answer too late to use, and reaps in full once one is in time", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const asks: [number, number][] = [];
    const cleaned: string[] = [];
    let lag = 800;
    const t = setup(
      {
        logger,
        cleanupConcurrency: 3,
        cleanupReaped: async (job) => {
          cleaned.push(job.id);
          return true;
        },
      },
      (s) => ({
        ...s,
        reapExpired: lateBy(
          clock,
          () => lag,
          asking(clock, asks, (w, l, ms) => s.reapExpired(w, l, ms)),
        ),
      }),
      clock,
    );
    for (let i = 0; i < 3; i += 1) t.memory.enqueue(i);
    await t.memory.claim("gone", 3, 100);
    await t.clock.advance(3_500);
    expect(asks).toEqual([
      [0, 1],
      [900, 1],
      [1_900, 1],
      [3_100, 1],
    ]);
    expect(cleaned).toEqual([]);
    expect(linesOf(logger.lines, "jobs.store_too_slow", ["step"])).toEqual([["warn", "reap"]]);
    // The probe at 3100 answers too late at 3900; the next, at 4700, answers in time.
    lag = 0;
    await t.clock.advance(1_200);
    expect(asks[4]).toEqual([4_700, 1]);
    expect(asks[5]?.[0]).toBe(4_700);
    expect(asks[5]?.[1]).toBeGreaterThan(1);
    expect(cleaned).toHaveLength(3);
    expect(linesOf(logger.lines, "jobs.store_in_time", ["step"])).toEqual([["warn", "reap"]]);
    await t.runner.stop(0);
  });

  it("uses a reap that answers late while its lease has time left", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const asked: number[] = [];
    const cleaned: [string, number][] = [];
    const t = setup(
      {
        logger,
        cleanupReaped: async (job) => {
          cleaned.push([job.id, clock.now()]);
          return true;
        },
      },
      (s) => ({
        ...s,
        reapExpired: lateBy(clock, 500, (w, l, ms) => s.reapExpired(w, l, ms), asked),
      }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(1_000);
    // One reap in flight at a time: at 0, 500 (empty), then 1000; the run lapsed at 100.
    expect(asked).toEqual([0, 500, 1_000]);
    expect(cleaned).toEqual([[id, 1_000]]);
    // Stop waits for the reap in flight, until callTimeoutMs after its grace period at most.
    const stopping = t.runner.stop(0);
    await t.clock.advance(300);
    await stopping;
  });

  it("keeps a run whose renewals all answer after the next tick", async () => {
    const clock = fakeClock();
    const t = setup(
      {},
      (s) => ({ ...s, renew: lateBy(clock, 400, (w, ids, ms) => s.renew(w, ids, ms)) }),
      clock,
    );
    const id = t.memory.enqueue(null);
    await t.clock.advance(3_000);
    expect(t.lost).toEqual([]);
    expect(t.started[0]?.ctx.signal.aborted).toBe(false);
    t.started[0]?.finish({ outcome: "completed" });
    await t.clock.advance(0);
    expect(t.settled).toEqual([[id, "completed"]]);
    await t.runner.stop(0);
  });

  it("claims beside a slow cleanup instead of waiting for it", async () => {
    const gate = Promise.withResolvers<boolean>();
    const { cleaned, wrap } = recording();
    const t = setup({ cleanupReaped: () => gate.promise }, wrap);
    const orphan = t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(100);
    expect(t.runner.cleaning).toBe(1);
    const id = t.memory.enqueue(null);
    await t.clock.advance(100);
    expect(t.started.map((s) => s.job.id)).toEqual([id]);
    expect(t.runner.running).toBe(1);
    expect(t.runner.cleaning).toBe(1);
    gate.resolve(true);
    await t.clock.advance(0);
    expect(cleaned).toEqual([orphan]);
    expect(t.runner.cleaning).toBe(0);
    t.started[0]?.finish({ outcome: "completed" });
    await t.runner.stop(0);
  });

  it("runs at most cleanupConcurrency cleanups, and stuck ones never keep handlers from claiming", async () => {
    let calls = 0;
    const t = setup({
      cleanupReaped: () => {
        calls += 1;
        // Ignores its signal and never returns.
        return new Promise(() => {});
      },
    });
    for (let i = 0; i < 3; i += 1) t.memory.enqueue(i);
    await t.memory.claim("gone", 3, 100);
    const jobs = [t.memory.enqueue("a"), t.memory.enqueue("b")];
    await t.clock.advance(1_000);
    // concurrency 2: one cleanup slot by default, beside two handler slots.
    expect(calls).toBe(1);
    expect(t.runner.cleaning).toBe(1);
    expect(t.started.map((s) => s.job.id)).toEqual(jobs);
    expect(t.runner.running).toBe(2);
    for (const s of t.started) s.finish({ outcome: "completed" });
    const stopping = t.runner.stop(0);
    await t.clock.advance(0);
    await stopping;
    expect(t.runner.cleaning).toBe(0);
  });

  it.each([
    ["returns when told to stop", true],
    ["ignores its signal", false],
  ])(
    "counts a reap lost to failing renewals as a failed call when the runner reaps the run again (cleanup %s)",
    async (_how, listens) => {
      const calls: [number, number][] = [];
      const clock = fakeClock();
      const logger = memoryLogger();
      const { scheduled, cleaned, wrap } = recording();
      const t = setup(
        {
          logger,
          // Enough slots that a call left running never keeps the runner from reaping.
          cleanupConcurrency: 3,
          cleanupReaped: (job, ctx) => {
            calls.push([clock.now(), job.cleanupAttempts]);
            return new Promise((resolve) => {
              if (listens) ctx.signal.addEventListener("abort", () => resolve(false));
            });
          },
        },
        (s) => ({ ...wrap(s), renew: failing }),
        clock,
      );
      const id = t.memory.enqueue(null);
      await t.memory.claim("gone", 1, 100);
      await t.clock.advance(20_000);
      // Each reap is lost at its deadline and reaped again at once: that reap records the lost one as a
      // failed call on the backoff, so the run is abandoned once maxAttempts (3) calls are counted.
      if (listens) {
        expect(calls).toEqual([
          [100, 0],
          [2_100, 1],
          [5_100, 2],
        ]);
        expect(scheduled).toEqual([
          [id, 2_100],
          [id, 5_100],
          [id, null],
        ]);
      } else {
        // The first call never returns, so every later reap is counted without a second call.
        expect(calls).toEqual([[100, 0]]);
        expect(scheduled).toEqual([
          [id, 2_100],
          [id, 4_100],
          [id, null],
        ]);
      }
      expect(cleaned).toEqual([]);
      expect(logger.lines.filter((l) => l.event === "jobs.reaped_again")).toHaveLength(3);
      expect(await t.memory.reapExpired("next", 10, 1_000)).toEqual([]);
      const stopping = t.runner.stop(0);
      await t.clock.advance(0);
      await stopping;
    },
  );

  it("counts a lost reap when the run comes back after its only cleanup slot was held for longer than a lease", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    let calls = 0;
    const t = setup(
      {
        logger,
        concurrency: 1,
        // Ignores its signal and returns true 3000 ms after it started.
        cleanupReaped: () => {
          calls += 1;
          return new Promise((resolve) => clock.setTimeout(() => resolve(true), 3_000));
        },
      },
      (s) => ({ ...s, renew: failing }),
      clock,
    );
    t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(20_000);
    // Each call's reap is lost at its deadline; the run comes back only once the call returns, and that
    // reap records the lost one as a failed call, so the policy is spent after maxAttempts (3) calls.
    expect(calls).toBe(3);
    const events = logger.lines.map((l) => l.event);
    expect(events.filter((e) => e === "jobs.reaped_again")).toHaveLength(3);
    expect(events).toContain("jobs.cleanup_abandoned");
    expect(await t.memory.reapExpired("next", 10, 1_000)).toEqual([]);
    await t.runner.stop(0);
  });

  it("logs a cleanup record that hangs at stop once", async () => {
    const logger = memoryLogger();
    const t = setup(
      {
        logger,
        cleanupReaped: (_job, ctx) =>
          new Promise((resolve) => ctx.signal.addEventListener("abort", () => resolve(false))),
      },
      (s) => ({ ...s, scheduleCleanup: never }),
    );
    t.memory.enqueue(null);
    await t.memory.claim("gone", 1, 100);
    await t.clock.advance(100);
    const stopping = t.runner.stop(0);
    await t.clock.advance(300);
    await stopping;
    const events = logger.lines.map((l) => l.event);
    expect(events.filter((e) => e === "jobs.record_cleanup_failed")).toHaveLength(1);
    expect(events.filter((e) => e === "jobs.cleanup_unrecorded")).toHaveLength(1);
  });

  it("throws an InvariantError for a callTimeoutMs not below leaseMs", () => {
    expect(() => setup({ callTimeoutMs: 1_000 })).toThrow(InvariantError);
    expect(() => setup({ callTimeoutMs: 1_000 })).toThrow(/callTimeoutMs/);
    expect(() => setup({ renewEveryMs: Number.NaN })).toThrow(/renewEveryMs/);
  });

  it("rejects a negative grace period instead of throwing, and keeps running", async () => {
    const t = setup();
    let stopping: Promise<void> | undefined;
    expect(() => {
      stopping = t.runner.stop(-1);
    }).not.toThrow();
    await expect(stopping).rejects.toBeInstanceOf(InvariantError);
    const id = t.memory.enqueue(null);
    await t.clock.advance(100);
    expect(t.started.map((s) => s.job.id)).toEqual([id]);
    t.started[0]?.finish({ outcome: "completed" });
    const stopped = t.runner.stop(0);
    await stopped;
    expect(t.settled).toEqual([[id, "completed"]]);
    // After a valid stop, a negative grace period still rejects; a valid one returns the same promise.
    await expect(t.runner.stop(-1)).rejects.toBeInstanceOf(InvariantError);
    expect(t.runner.stop(0)).toBe(stopped);
  });

  it("throws an InvariantError for malformed options", () => {
    const thrown = (() => {
      try {
        setup({ concurrency: 0 });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(thrown).toBeInstanceOf(InvariantError);
    expect(isInvariantError(thrown)).toBe(true);
    expect(() => setup({ renewEveryMs: 1_000 })).toThrow(InvariantError);
    expect(() => setup({ renewEveryMs: 1_000 })).toThrow(/renewEveryMs/);
    expect(() => setup({ callTimeoutMs: 0 })).toThrow(/callTimeoutMs/);
    expect(() => setup({ cleanupConcurrency: 1.5 })).toThrow(/cleanupConcurrency/);
  });

  it("checks pollMs before it starts any timer", () => {
    const clock = fakeClock();
    expect(() => setup({ pollMs: 0 }, undefined, clock)).toThrow(InvariantError);
    expect(() => setup({ pollMs: 0 }, undefined, clock)).toThrow(/pollMs/);
    expect(clock.pending()).toBe(0);
  });

  it("does not let a handler settle a run as interrupted", () => {
    expect([completes, interrupts]).toHaveLength(2);
  });
});

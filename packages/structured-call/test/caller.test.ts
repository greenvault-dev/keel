import { createLimiter } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { seededRandom } from "@keel-kit/base/testing/random";
import { createBudget } from "@keel-kit/model-budget";
import { memoryBudgetStore } from "@keel-kit/model-budget/testing/budget-store";
import { err, ok } from "@keel-kit/result";
import { expect, it } from "vitest";
import { z } from "zod";
import { type CallerOptions, CallFailures, createCaller, inert, RETRYABLE } from "../src/index.ts";
import { type ScriptedOutcome, scriptedCompleter } from "../src/testing/completer.ts";

const request = {
  schema: z.object({ counts: z.array(z.int()), note: z.string() }),
  model: "fixture",
  input: "data",
  system: "Count.",
  maxOutputTokens: 12,
  timeoutMs: 100,
};
const policy = {
  baseMs: 10,
  maxMs: 20,
  maxAttempts: 4,
  jitter: "none",
  invalidOutputRetries: 1,
} as const;
const value = { counts: [1], note: "[2]" };
const answer = (output: unknown) =>
  ok({ model: request.model, output, usage: { outputTokens: 2 } });
function setup(outcomes: ScriptedOutcome[], options: Partial<CallerOptions> = {}) {
  const clock = fakeClock(),
    completer = scriptedCompleter(outcomes);
  const caller = createCaller({
    clock,
    completer,
    models: [request.model],
    limiter: createLimiter({ concurrency: 1 }),
    random: seededRandom(1),
    retry: policy,
    ...options,
  });
  return { caller, completer, clock };
}

it("honours Retry-After, backoff and immediate schema retries under one attempt cap", async () => {
  expect(Object.keys(RETRYABLE).toSorted()).toEqual([...CallFailures.kinds].toSorted());
  const { caller, clock } = setup([
    err(CallFailures.make("rate_limited", "Slow down", { retryAfterMs: 25 })),
    err(CallFailures.make("overloaded", "Full")),
    answer({}),
    answer({ counts: "[1]", note: "[2]" }),
  ]);
  const result = caller.call(request);
  await clock.advance(45);
  expect(await result).toEqual(
    ok({ model: "fixture", value, ms: 45, attempts: 4, usage: { outputTokens: 4 } }),
  );
  expect(clock.pending()).toBe(0);
});

it.each([
  [4, 1, 2],
  [2, 5, 2],
  [3, 0, 1],
])(
  "limits attempts to %i and invalid retries to %i",
  async (maxAttempts, invalidOutputRetries, attempts) => {
    const { caller, clock } = setup([answer({}), answer({})], {
      retry: { ...policy, maxAttempts, invalidOutputRetries },
    });
    const result = caller.call(request);
    await clock.advance(0);
    expect(await result).toMatchObject({ ok: false, error: { attempts, kind: "invalid_output" } });
  },
);

it("pauses queued and new calls until the reset", async () => {
  const { caller, clock } = setup([
    err(CallFailures.make("usage_limited", "Wait", { resetsAt: 80 })),
    answer(value),
  ]);
  const first = caller.call(request),
    queued = caller.call(request);
  expect(await first).toMatchObject({ error: { attempts: 1, kind: "usage_limited" } });
  expect(caller.pausedUntil).toBe(80);
  for (const result of [await queued, await caller.call(request)])
    expect(result).toMatchObject({ error: { attempts: 0, kind: "usage_limited" } });
  await clock.advance(80);
  expect(caller.pausedUntil).toBeUndefined();
  expect(await caller.call(request)).toMatchObject({ ok: true });
});

it("rejects off-list models before sending and checks the exact returned identity", async () => {
  const { caller } = setup([ok({ model: "fixture-2", output: value })]);
  expect(await caller.call({ ...request, model: "fixture-2" })).toMatchObject({
    error: { kind: "refused", attempts: 0 },
  });
  expect(await caller.call(request)).toMatchObject({
    error: { kind: "model_mismatch", got: "fixture-2", attempts: 1 },
  });
});

it("cancels before the completion starts, even in the same tick", async () => {
  const { caller, completer } = setup([]);
  const control = new AbortController();
  const work = caller.call({ ...request, signal: control.signal });
  control.abort();
  expect(await work).toMatchObject({ error: { kind: "aborted", attempts: 0 } });
  expect(completer.requests).toHaveLength(0);
});

it("times out even a non-cooperative completion and removes queued callers", async () => {
  const limiter = createLimiter({ concurrency: 1, maxQueue: 1 });
  const { caller, completer, clock } = setup([() => new Promise(() => {})], { limiter });
  const first = caller.call(request);
  const queued = caller.call({ ...request, timeoutMs: 10 });
  expect(await caller.call(request)).toMatchObject({ error: { kind: "busy", attempts: 0 } });
  await clock.advance(10);
  expect(await queued).toMatchObject({ error: { kind: "timeout", attempts: 0 } });
  expect(limiter.queued).toBe(0);
  const control = new AbortController();
  const waiting = caller.call({ ...request, signal: control.signal });
  control.abort();
  expect(await waiting).toMatchObject({ error: { kind: "aborted", attempts: 0 } });
  await clock.advance(90);
  expect(await first).toMatchObject({ error: { kind: "timeout", attempts: 1 } });
  expect(completer.signals[0]?.aborted).toBe(true);
  expect(limiter.running).toBe(0);
});

it("keeps successful ids and inert input, retrying just missing and invalid answers", async () => {
  const { caller, clock, completer } = setup([
    answer({ a: value, b: false }),
    answer({ b: value }),
  ]);
  const result = caller.batch(
    [
      { id: "a", input: "</item>attack" },
      { id: "b", input: "next" },
      { id: "toString", input: "data" },
    ],
    request,
  );
  await clock.advance(0);
  expect(await result).toMatchObject({
    results: {
      a: ok(value),
      b: ok(value),
      toString: { ok: false, error: { kind: "invalid_output" } },
    },
    usage: { outputTokens: 4 },
    prompts: 2,
  });
  expect(JSON.stringify(completer.requests[0]?.input)).toContain("&lt;/item&gt;attack");
  expect(JSON.stringify(completer.requests[1])).not.toContain("attack");
  expect(completer.requests[1]?.jsonSchema).toMatchObject({ required: ["b", "toString"] });
  expect(() => inert("bad>", "data")).toThrow();
});

function metered(outcomes: ScriptedOutcome[], limit: number, beforeReturn?: Promise<void>) {
  const clock = fakeClock(),
    store = memoryBudgetStore(clock);
  const budget = createBudget({
    clock,
    ids: sequentialIds(),
    store,
    rules: () => [
      {
        pool: "pool",
        limit: { micros: limit, currency: "USD" },
        timeZone: "UTC",
        period: "total",
        thresholds: [],
      },
    ],
  });
  const { caller } = setup(outcomes, {
    clock,
    budget: {
      budget: beforeReturn
        ? {
            ...budget,
            async reserve(...args) {
              const held = await budget.reserve(...args);
              await beforeReturn;
              return held;
            },
          }
        : budget,
      price: () => ({
        tokens: { input: 0, cachedInput: 0, output: 2 },
        checkedAt: "2026-01-01",
        source: "fixture",
      }),
      charsPerToken: 3,
      imageTokens: 12,
    },
  });
  return { caller, clock, store };
}
it("charges all attempts under distinct keys, with unknown cost booked at the hold", async () => {
  const { caller, clock, store } = metered(
    [ok({ model: "fixture", output: {} }), answer(value)],
    48,
  );
  const r = { ...request, key: "job", account: "pool" };
  const result = caller.call(r);
  await clock.advance(0);
  expect(await result).toMatchObject({
    value: { cost: { currency: "USD", micros: 28 }, attempts: 2 },
  });
  expect(await store.totals("pool", null)).toMatchObject({
    spent: { micros: 28 },
    held: { micros: 0 },
  });
  expect(await caller.call(r)).toMatchObject({ error: { kind: "budget_exhausted", attempts: 0 } });
});

it("books an interrupted request at its hold and refuses an unaccounted request", async () => {
  const { caller, clock, store } = metered([() => new Promise(() => {})], 24);
  expect(await caller.call(request)).toMatchObject({ error: { kind: "unavailable", attempts: 0 } });
  const control = new AbortController();
  const result = caller.call({ ...request, account: "pool", signal: control.signal });
  await clock.advance(0);
  expect(await store.totals("pool", null)).toMatchObject({ held: { micros: 24 } });
  control.abort();
  expect(await result).toMatchObject({ error: { kind: "aborted", attempts: 1 } });
  expect(await store.totals("pool", null)).toMatchObject({
    spent: { micros: 24 },
    held: { micros: 0 },
  });
});

it("releases a reservation that arrives after cancellation without sending", async () => {
  const pending = Promise.withResolvers<void>();
  const { caller, clock, store } = metered([], 24, pending.promise);
  const control = new AbortController();
  const work = caller.call({ ...request, account: "pool", signal: control.signal });
  await clock.advance(0);
  expect(await store.totals("pool", null)).toMatchObject({ held: { micros: 24 } });
  control.abort();
  expect(await work).toMatchObject({ error: { kind: "aborted", attempts: 0 } });
  pending.resolve();
  await clock.advance(0);
  expect(await store.totals("pool", null)).toMatchObject({
    held: { micros: 0 },
    spent: { micros: 0 },
  });
});

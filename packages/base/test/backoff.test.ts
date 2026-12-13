import { describe, expect, it } from "vitest";
import { type BackoffPolicy, backoffDelay, checkBackoffPolicy } from "../src/index.ts";
import { seededRandom } from "../src/testing/random.ts";

const policy = (over: Partial<BackoffPolicy>): BackoffPolicy => ({
  baseMs: 100,
  maxMs: 1_000,
  jitter: "none",
  ...over,
});

describe("backoffDelay", () => {
  it.each([
    [1, 100],
    [2, 200],
    [3, 400],
    [4, 800],
    [5, 1_000],
    [60, 1_000],
  ])("without jitter, attempt %i waits %i ms (capped at maxMs)", (attempt, ms) => {
    expect(backoffDelay(policy({}), attempt, seededRandom(1))).toBe(ms);
  });

  it("uses the factor", () => {
    expect(backoffDelay(policy({ factor: 3 }), 3, seededRandom(1))).toBe(900);
  });

  it("counts every call in maxAttempts: 3 allows two retries", () => {
    const p = policy({ maxAttempts: 3 });
    expect([1, 2, 3].map((a) => backoffDelay(p, a, seededRandom(1)))).toEqual([100, 200, null]);
  });

  it("allows no retry at maxAttempts 1, and treats 0 as a bug", () => {
    expect(backoffDelay(policy({ maxAttempts: 1 }), 1, seededRandom(1))).toBeNull();
    expect(() => backoffDelay(policy({ maxAttempts: 0 }), 1, seededRandom(1))).toThrow(/>= 1/);
  });

  it.each([
    ["full", 0, 800],
    ["equal", 400, 800],
  ] as const)("%s jitter stays in [%i, %i] for attempt 4", (jitter, low, high) => {
    const random = seededRandom(7);
    const seen = Array.from(
      { length: 200 },
      () => backoffDelay(policy({ jitter }), 4, random) ?? -1,
    );
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(low);
    expect(Math.max(...seen)).toBeLessThanOrEqual(high);
    expect(new Set(seen).size).toBeGreaterThan(50);
    // Full jitter reaches below the half that equal jitter never leaves.
    if (jitter === "full") expect(Math.min(...seen)).toBeLessThan(400);
  });

  // The expected delays come from a separate reference: the published mulberry32 generator, its words
  // split into bytes and rejection-sampled in BigInt, written apart from base's own code.
  it.each([
    ["full", [9, 36, 23]],
    ["equal", [98, 163, 264]],
  ] as const)("%s jitter at seed 3 waits %j for attempts 1 to 3", (jitter, expected) => {
    const random = seededRandom(3);
    const delays = [1, 2, 3].map((a) => backoffDelay(policy({ jitter }), a, random));
    expect(delays).toEqual(expected);
  });

  it("stays at 0 for baseMs 0 at any attempt, never NaN", () => {
    for (const jitter of ["none", "full", "equal"] as const) {
      expect(backoffDelay(policy({ baseMs: 0, jitter }), 1_100, seededRandom(1))).toBe(0);
    }
  });

  it("caps at maxMs once the growth overflows", () => {
    const p = policy({ baseMs: 1_000, maxMs: 2 ** 48 - 1, jitter: "full" });
    const delay = backoffDelay(p, 2_000, seededRandom(1)) ?? -1;
    expect(delay).toBeGreaterThanOrEqual(0);
    expect(delay).toBeLessThan(2 ** 48);
  });

  it("treats a malformed policy or attempt as a bug", () => {
    expect(() => backoffDelay(policy({}), 0, seededRandom(1))).toThrow(/attempt/);
    expect(() => backoffDelay(policy({ maxMs: 10 }), 1, seededRandom(1))).toThrow(/baseMs/);
    // A maxMs randomInt cannot draw under is refused up front, whatever the jitter.
    expect(() => backoffDelay(policy({ maxMs: 2 ** 48 }), 1, seededRandom(1))).toThrow(/2\^48/);
  });
});

describe("checkBackoffPolicy", () => {
  it.each([
    ["a maxMs below baseMs", { maxMs: 10 }, /baseMs/],
    ["a factor below 1", { factor: 0.5 }, /factor/],
    ["a maxAttempts of 0", { maxAttempts: 0 }, />= 1/],
  ] as const)("throws for %s, before any delay is asked for", (_name, over, message) => {
    expect(() => checkBackoffPolicy(policy(over))).toThrow(message);
  });

  it("accepts a well-formed policy", () => {
    expect(() => checkBackoffPolicy(policy({ maxAttempts: 4, jitter: "equal" }))).not.toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { type LimitRule, memoryRateLimiter, waitForSlot } from "../src/index.ts";
import { fakeClock } from "../src/testing/clock.ts";

const api: LimitRule = { name: "api", key: "all", limit: 1, windowMs: 1_000 };
const rules = [api];

describe("waitForSlot", () => {
  it("waits retryAfterMs on the clock and takes again", async () => {
    const clock = fakeClock();
    const limiter = memoryRateLimiter({ maxKeys: 10, whenFull: "deny", clock });
    await limiter.take(rules);
    await clock.advance(400);
    let got: unknown;
    void waitForSlot(limiter, rules, { clock }).then((r) => {
      got = r;
    });
    await clock.advance(599);
    expect(got).toBeUndefined();
    await clock.advance(1);
    expect(got).toMatchObject({ ok: true });
  });

  it("returns rate_limited at once when the slot lies past maxWaitMs", async () => {
    const clock = fakeClock();
    const limiter = memoryRateLimiter({ maxKeys: 10, whenFull: "deny", clock });
    await limiter.take(rules);
    const result = await waitForSlot(limiter, rules, { clock, maxWaitMs: 999 });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: "rate_limited", rule: "api", retryAfterMs: 1_000 },
    });
    expect(clock.pending()).toBe(0);
  });

  it("returns aborted when the signal ends the wait", async () => {
    const clock = fakeClock();
    const limiter = memoryRateLimiter({ maxKeys: 10, whenFull: "deny", clock });
    await limiter.take(rules);
    const controller = new AbortController();
    const pending = waitForSlot(limiter, rules, { clock, signal: controller.signal });
    await clock.advance(10);
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, error: { kind: "aborted" } });
    expect(clock.pending()).toBe(0);
  });
});

describe("memoryRateLimiter", () => {
  it("names the refusing rule with the longest wait", async () => {
    const clock = fakeClock();
    const limiter = memoryRateLimiter({ maxKeys: 10, whenFull: "deny", clock });
    const both: LimitRule[] = [
      { name: "minute", key: "a", limit: 1, windowMs: 60_000 },
      { name: "second", key: "a", limit: 1, windowMs: 1_000 },
    ];
    await limiter.take(both);
    expect(await limiter.take(both)).toMatchObject({
      ok: false,
      error: { rule: "minute", retryAfterMs: 60_000 },
    });
  });

  it("treats a malformed rule, a repeated rule or a bad maxKeys as a bug", async () => {
    const clock = fakeClock();
    expect(() => memoryRateLimiter({ maxKeys: 0, whenFull: "deny", clock })).toThrow(/maxKeys/);
    const limiter = memoryRateLimiter({ maxKeys: 10, whenFull: "deny", clock });
    await expect(limiter.take([{ name: "a", key: "k", limit: 0, windowMs: 1 }])).rejects.toThrow(
      /limit/,
    );
    await expect(limiter.take([api, api])).rejects.toThrow(/once/);
  });
});

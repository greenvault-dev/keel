import { defineFailures, err, type FailureOf, ok, type Result } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type BackoffPolicy, retry } from "../src/index.ts";
import { fakeClock } from "../src/testing/clock.ts";
import { seededRandom } from "../src/testing/random.ts";

const CallFailures = defineFailures({
  busy: z.object({ retryAfterMs: z.number().exactOptional() }),
  refused: z.object({}),
});
type CallFailure = FailureOf<typeof CallFailures>;
const busy = (retryAfterMs?: number): Result<never, CallFailure> =>
  err(CallFailures.make("busy", "busy", retryAfterMs === undefined ? {} : { retryAfterMs }));
const policy: BackoffPolicy = { baseMs: 100, maxMs: 1_000, jitter: "none", maxAttempts: 4 };

/** Records the clock time of each call and answers from the script, the last answer repeating. */
function scripted(clock: { now(): number }, answers: readonly Result<string, CallFailure>[]) {
  const at: number[] = [];
  const last = answers.at(-1) ?? busy();
  const call = async (attempt: number): Promise<Result<string, CallFailure>> => {
    at.push(clock.now());
    return answers[attempt - 1] ?? last;
  };
  return { at, call };
}

describe("retry", () => {
  it("makes maxAttempts calls in all, waiting the policy's delays, and returns the last failure", async () => {
    const clock = fakeClock();
    const { at, call } = scripted(clock, [busy()]);
    const run = retry(call, { policy, clock, random: seededRandom(1) });
    await clock.advance(10_000);
    expect(await run).toMatchObject({ ok: false, error: { kind: "busy" } });
    expect(at).toEqual([0, 100, 300, 700]);
  });

  it("returns the first success", async () => {
    const clock = fakeClock();
    const { at, call } = scripted(clock, [busy(), ok("done")]);
    const run = retry(call, { policy, clock, random: seededRandom(1) });
    await clock.advance(1_000);
    expect(await run).toEqual({ ok: true, value: "done" });
    expect(at).toEqual([0, 100]);
  });

  it("lets the hook stop on a failure and set the next delay beyond maxMs", async () => {
    const clock = fakeClock();
    const { at, call } = scripted(clock, [
      busy(5_000),
      busy(),
      err(CallFailures.make("refused", "no")),
    ]);
    const seen: number[] = [];
    const run = retry(call, {
      policy,
      clock,
      random: seededRandom(1),
      shouldRetry: (f, attempt) => {
        seen.push(attempt);
        if (f.kind === "refused") return false;
        return f.retryAfterMs === undefined ? true : { delayMs: f.retryAfterMs };
      },
    });
    await clock.advance(10_000);
    expect(await run).toMatchObject({ ok: false, error: { kind: "refused" } });
    expect(at).toEqual([0, 5_000, 5_200]);
    expect(seen).toEqual([1, 2, 3]);
  });

  it("throws for a malformed policy before the first call", async () => {
    const clock = fakeClock();
    for (const bad of [
      { maxAttempts: 0 },
      { maxAttempts: 2.5 },
      { maxAttempts: -1 },
      { factor: 0 },
    ]) {
      const { at, call } = scripted(clock, [busy()]);
      const run = retry(call, { policy: { ...policy, ...bad }, clock, random: seededRandom(1) });
      await expect(run).rejects.toThrow("backoff");
      expect(at).toEqual([]);
    }
  });

  it("makes one call at maxAttempts 1", async () => {
    const clock = fakeClock();
    const { at, call } = scripted(clock, [busy()]);
    const result = await retry(call, {
      policy: { ...policy, maxAttempts: 1 },
      clock,
      random: seededRandom(1),
    });
    expect(result).toMatchObject({ ok: false, error: { kind: "busy" } });
    expect(at).toEqual([0]);
  });

  it("returns aborted on an abort during a wait or before the first call", async () => {
    const clock = fakeClock();
    const controller = new AbortController();
    const { at, call } = scripted(clock, [busy()]);
    const run = retry(call, { policy, clock, random: seededRandom(1), signal: controller.signal });
    await clock.advance(50);
    controller.abort();
    expect(await run).toMatchObject({ ok: false, error: { kind: "aborted" } });
    expect(at).toEqual([0]);
    expect(clock.pending()).toBe(0);

    const before = await retry(call, {
      policy,
      clock,
      random: seededRandom(1),
      signal: controller.signal,
    });
    expect(before).toMatchObject({ ok: false, error: { kind: "aborted" } });
    expect(at).toEqual([0]);
  });

  it("lets a throw through as the bug it is, and refuses a bad hook delay", async () => {
    const clock = fakeClock();
    await expect(
      retry(() => Promise.reject(new Error("bug")), { policy, clock, random: seededRandom(1) }),
    ).rejects.toThrow("bug");
    const { call } = scripted(clock, [busy()]);
    await expect(
      retry(call, { policy, clock, random: seededRandom(1), shouldRetry: () => ({ delayMs: -1 }) }),
    ).rejects.toThrow(/delayMs/);
  });
});

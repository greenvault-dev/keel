import { fakeClock } from "@keel-kit/base/testing/clock";
import { describe, expect, it } from "vitest";
import { type Condition, needsOwnerFailure, pollUntil, waitTimeoutFailure } from "../src/index.ts";

const condition: Condition = { kind: "visible", at: { by: "id", id: "done" } };

describe("pollUntil", () => {
  it("returns as soon as the condition holds, with the elapsed time", async () => {
    const clock = fakeClock();
    let looks = 0;
    const p = pollUntil(() => ({ met: ++looks === 3 }), {
      clock,
      condition,
      timeoutMs: 1_000,
      pollMs: 100,
    });
    await clock.advance(1_000);
    expect(await p).toEqual({ ok: true, value: { elapsedMs: 200 } });
    expect(looks).toBe(3);
  });

  it("looks a last time at the deadline", async () => {
    const clock = fakeClock();
    const p = pollUntil(() => ({ met: clock.now() >= 250 }), {
      clock,
      condition,
      timeoutMs: 250,
      pollMs: 100,
    });
    await clock.advance(300);
    expect(await p).toEqual({ ok: true, value: { elapsedMs: 250 } });
  });

  it("times out naming the condition, the timeout, the elapsed time, the last value and the page", async () => {
    const clock = fakeClock();
    const p = pollUntil(() => ({ met: false, last: "hidden" }), {
      clock,
      condition,
      timeoutMs: 300,
      context: () => ({
        title: "Checkout",
        url: "https://shop.example/pay?card=4111&session=abc#frag",
        recent: ["TypeError: x is undefined"],
      }),
    });
    await clock.advance(400);
    const r = await p;
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("WAIT_TIMEOUT");
    expect(r.error.message).toBe(
      'wait for visible=id=done timed out after 300 ms (timeout 300 ms); last value: hidden; title "Checkout" at https://shop.example/pay',
    );
    expect(r.error.details).toEqual({
      wait: { condition: "visible=id=done", timeoutMs: 300, elapsedMs: 300, last: "hidden" },
      tail: ["TypeError: x is undefined"],
    });
  });

  it("ends at once with the failure a probe returns, long before the deadline", async () => {
    const clock = fakeClock();
    let looks = 0;
    const locked = needsOwnerFailure("device-locked", "the device is locked", "unlock it");
    const p = pollUntil(() => ((looks += 1) === 2 ? locked : { met: false, last: "hidden" }), {
      clock,
      condition,
      timeoutMs: 10_000,
      pollMs: 100,
    });
    await clock.advance(100);
    expect(await p).toEqual({ ok: false, error: locked });
    expect([looks, clock.now()]).toEqual([2, 100]);
  });

  it("a zero timeout looks once", async () => {
    let looks = 0;
    const r = await pollUntil(() => ({ met: (looks += 1) > 1 }), {
      clock: fakeClock(),
      condition,
      timeoutMs: 0,
    });
    expect([r.ok, looks]).toEqual([false, 1]);
  });
});

describe("waitTimeoutFailure", () => {
  it("redacts a URL seen while waiting on url=", () => {
    const f = waitTimeoutFailure({
      condition: { kind: "url", pattern: "/done" },
      timeoutMs: 10,
      elapsedMs: 10,
      last: "https://user:pw@example.com/step?token=abc",
    });
    expect(f.details?.wait?.last).toBe("https://example.com/step");
    expect(f.message).not.toContain("token=abc");
  });

  it("keeps only the last ten recent errors, redacted", () => {
    const recent = Array.from(
      { length: 12 },
      (_, i) => `error ${i} Bearer abcdefghijklmnopqrstuvwxyz`,
    );
    const f = waitTimeoutFailure({ condition, timeoutMs: 1, elapsedMs: 1, context: { recent } });
    expect(f.details?.tail).toHaveLength(10);
    expect(f.details?.tail?.[0]?.startsWith("error 2")).toBe(true);
    expect(JSON.stringify(f.details)).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { type Clock, every, systemClock } from "../src/index.ts";
import { fakeClock } from "../src/testing/clock.ts";

const LIMIT = 2 ** 31 - 1;

/** Whether a timer handle keeps the Node process alive. */
function hasRef(handle: unknown): unknown {
  if (typeof handle !== "object" || handle === null) return handle;
  const method: unknown = Reflect.get(handle, "hasRef");
  return typeof method === "function" ? Reflect.apply(method, handle, []) : undefined;
}

function handlesOf(spy: { mock: { results: { value: unknown }[] } }): unknown[] {
  return spy.mock.results.map((r) => r.value);
}

afterEach(() => {
  // Spies first: a spy taken under fake timers would otherwise put the fake setTimeout back.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("systemClock", () => {
  it("waits out a delay past the platform limit in steps and fires at its due time", () => {
    vi.useFakeTimers();
    const clock = systemClock();
    const start = clock.now();
    const firedAt: number[] = [];
    // 30 days: past the limit, so the platform alone would fire it at once.
    const delay = 30 * 24 * 3_600_000;
    clock.setTimeout(() => firedAt.push(clock.now() - start), delay);
    vi.advanceTimersByTime(LIMIT);
    expect(firedAt).toEqual([]);
    vi.advanceTimersByTime(delay - LIMIT - 1);
    expect(firedAt).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(firedAt).toEqual([delay]);
  });

  it("cancels a long delay after it has been re-armed", () => {
    vi.useFakeTimers();
    const clock = systemClock();
    let fired = 0;
    const cancel = clock.setTimeout(
      () => {
        fired += 1;
      },
      2 * LIMIT + 10,
    );
    vi.advanceTimersByTime(LIMIT + 1);
    cancel();
    vi.advanceTimersByTime(2 * LIMIT);
    expect(fired).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("with unref, its timer does not keep the process alive; without, it does", () => {
    const spy = vi.spyOn(globalThis, "setTimeout");
    const cancelHeld = systemClock().setTimeout(() => {}, 1_000);
    const cancelFree = systemClock({ unref: true }).setTimeout(() => {}, 1_000);
    expect(handlesOf(spy).map(hasRef)).toEqual([true, false]);
    cancelHeld();
    cancelFree();
  });

  it("is itself a clock, with referenced timers, so passing it uncalled works", () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, "setTimeout");
    const clock: Clock = systemClock;
    expect(clock.now()).toBe(Date.now());
    let fired = 0;
    clock.setTimeout(() => {
      fired += 1;
    }, 50);
    vi.advanceTimersByTime(50);
    expect(fired).toBe(1);
    expect(handlesOf(spy).map(hasRef)).toEqual([true]);
  });

  it("with unref, a re-armed step is released too", () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, "setTimeout");
    const cancel = systemClock({ unref: true }).setTimeout(() => {}, LIMIT + 10);
    vi.advanceTimersByTime(LIMIT);
    expect(handlesOf(spy).map(hasRef)).toEqual([false, false]);
    cancel();
  });
});

describe("fakeClock", () => {
  it("runs overlapping advances one after the other", async () => {
    const clock = fakeClock();
    const firedAt: number[] = [];
    clock.setTimeout(() => firedAt.push(clock.now()), 150);
    await Promise.all([clock.advance(100), clock.advance(100)]);
    expect(clock.now()).toBe(200);
    expect(firedAt).toEqual([150]);
  });

  it("treats advancing by Infinity as a bug", () => {
    expect(() => fakeClock().advance(Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });

  it("drains without arming a platform timer", async () => {
    const spy = vi.spyOn(globalThis, "setTimeout");
    const clock = fakeClock();
    const cancel = every(clock, 1_000, () => {});
    await clock.advance(10_000);
    cancel();
    expect(spy).not.toHaveBeenCalled();
  });

  it("runs a week of a 15 s ticker, each tick's promise chain settled before the next", async () => {
    const clock = fakeClock();
    const week = 7 * 24 * 3_600_000;
    let settled = 0;
    let outOfOrder = 0;
    const cancel = every(clock, 15_000, async () => {
      const due = clock.now();
      await Promise.resolve();
      await Promise.resolve();
      if (settled !== due / 15_000 - 1) outOfOrder += 1;
      settled += 1;
    });
    await clock.advance(week);
    cancel();
    expect(settled).toBe(week / 15_000);
    expect(outOfOrder).toBe(0);
  });

  it("fires a ticker jumped by set() once on the next advance, then keeps the cadence from the jump", async () => {
    const clock = fakeClock();
    const at: number[] = [];
    const cancel = every(clock, 1_000, () => {
      at.push(clock.now());
    });
    await clock.advance(1_000);
    clock.set(3_600_000);
    await clock.advance(2_500);
    cancel();
    expect(at).toEqual([1_000, 3_600_000, 3_601_000, 3_602_000]);
  });
});

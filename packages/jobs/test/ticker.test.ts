import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { describe, expect, it } from "vitest";
import { startTicker } from "../src/index.ts";

describe("startTicker", () => {
  it("runs a pass at once and then every everyMs, with the clock's time, until stopped", async () => {
    const clock = fakeClock({ now: 1_000 });
    const at: number[] = [];
    const ticker = startTicker({
      everyMs: 100,
      clock,
      tick: async (now) => {
        at.push(now);
        return 0;
      },
    });
    await clock.advance(250);
    await ticker.stop();
    await clock.advance(500);
    expect(at).toEqual([1_000, 1_100, 1_200]);
    expect(clock.pending()).toBe(0);
  });

  it("skips a pass that falls due while a slow one runs, and runNow joins it", async () => {
    const clock = fakeClock();
    const gate = Promise.withResolvers<number>();
    const at: number[] = [];
    const ticker = startTicker({
      everyMs: 100,
      clock,
      tick: (now) => {
        at.push(now);
        return at.length === 1 ? gate.promise : Promise.resolve(0);
      },
    });
    await clock.advance(350);
    expect(at).toEqual([0]);
    const joined = ticker.runNow();
    expect(at).toEqual([0]);
    gate.resolve(3);
    expect(await joined).toEqual({ fired: 3 });
    await clock.advance(50);
    expect(at).toEqual([0, 400]);
    await ticker.stop();
  });

  it("beats only after a pass that completed", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const beats: number[] = [];
    let calls = 0;
    const ticker = startTicker({
      everyMs: 100,
      clock,
      logger,
      tick: async () => {
        calls += 1;
        if (calls === 1) throw new Error("store down");
        return 1;
      },
      beat: async (now) => {
        beats.push(now);
      },
    });
    await clock.advance(0);
    expect(beats).toEqual([]);
    expect(logger.lines.map((l) => l.event)).toContain("jobs.tick_failed");
    await clock.advance(100);
    expect(beats).toEqual([100]);
    await ticker.stop();
  });

  it("runNow resolves with the count and rejects with a failed beat", async () => {
    const clock = fakeClock();
    let beatFails = false;
    const ticker = startTicker({
      everyMs: 1_000,
      clock,
      tick: async () => 2,
      beat: async () => {
        if (beatFails) throw new Error("beat");
      },
    });
    await clock.advance(0);
    expect(await ticker.runNow()).toEqual({ fired: 2 });
    beatFails = true;
    await expect(ticker.runNow()).rejects.toThrow("beat");
    await ticker.stop();
  });

  it("stop waits for the pass in flight, and runNow after stop runs nothing", async () => {
    const clock = fakeClock();
    const gate = Promise.withResolvers<number>();
    let calls = 0;
    const ticker = startTicker({
      everyMs: 100,
      clock,
      tick: () => {
        calls += 1;
        return gate.promise;
      },
    });
    let stopped = false;
    const stopping = ticker.stop().then(() => {
      stopped = true;
    });
    await clock.advance(0);
    expect(stopped).toBe(false);
    gate.resolve(1);
    await stopping;
    expect(await ticker.runNow()).toEqual({ fired: 0 });
    await clock.advance(1_000);
    expect(calls).toBe(1);
  });
});

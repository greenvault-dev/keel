import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { type Clock, systemClock } from "../src/index.ts";
import { fakeClock } from "../src/testing/clock.ts";
import { describeClockConformance } from "../src/testing.ts";

describeClockConformance(
  () => {
    const clock = systemClock();
    // Waits on the clock's own timer, scheduled after the case's timers, so those fire first.
    const pass = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        clock.setTimeout(resolve, ms);
      });
    return { clock, pass };
  },
  vitestApi,
  { label: "system clock" },
);

describeClockConformance(
  () => {
    // systemClock itself, passed where a Clock is wanted without being called.
    const clock: Clock = systemClock;
    const pass = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        clock.setTimeout(resolve, ms);
      });
    return { clock, pass };
  },
  vitestApi,
  { label: "system clock, uncalled" },
);

describeClockConformance(
  () => {
    const clock = fakeClock({ now: 1_700_000_000_000 });
    return { clock, pass: (ms: number) => clock.advance(ms) };
  },
  vitestApi,
  { label: "fake clock" },
);

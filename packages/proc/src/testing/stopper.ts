// The fake Stopper: a set of running ids. It records every stop and can be told to fail one, or to leave
// one running after stop, so teardown's failure paths can be driven without a device.
import type { Stopper } from "../stopper.ts";

export interface FakeStopperOptions {
  /** Ids that run from the start. */
  readonly running?: Iterable<string>;
  /** Ids whose stop throws (and leaves them running). */
  readonly failStop?: Iterable<string>;
  /** Ids whose stop resolves but leaves them running. */
  readonly stuck?: Iterable<string>;
}

export type FakeStopper = Stopper & {
  /** The ids running now. */
  readonly running: ReadonlySet<string>;
  /** Every id stop was called with, oldest first. */
  readonly stops: readonly string[];
  /** Marks an id as running. */
  start(id: string): void;
};

export function fakeStopper(o?: FakeStopperOptions): FakeStopper {
  const running = new Set(o?.running ?? []);
  const failStop = new Set(o?.failStop ?? []);
  const stuck = new Set(o?.stuck ?? []);
  const stops: string[] = [];
  return {
    running,
    stops,
    start(id) {
      running.add(id);
    },
    async stop(id) {
      stops.push(id);
      await Promise.resolve();
      if (failStop.has(id)) throw new Error(`the fake stop of ${id} failed`);
      if (!stuck.has(id)) running.delete(id);
    },
    async isGone(id) {
      await Promise.resolve();
      return !running.has(id);
    },
  };
}

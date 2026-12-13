// ui-contracts/testing/viewport (neutral): a ViewportSource the test drives.

import type { Cancel } from "@keel-kit/base";
import type { Viewport, ViewportSource } from "../seams.ts";

export interface FakeViewport extends ViewportSource {
  /** The viewport subscribers were last given. */
  current(): Viewport;
  /** Changes the viewport and calls every subscriber with it. */
  emit(v: Partial<Viewport>): void;
}

/** A phone-sized viewport with no keyboard: the fake's starting point. */
export const VIEWPORT_DEFAULT: Viewport = {
  height: 844,
  keyboard: 0,
  safe: { top: 47, right: 0, bottom: 34, left: 0 },
  corner: 47,
};

/** A fake ViewportSource starting at `init` over VIEWPORT_DEFAULT. */
export function fakeViewport(init?: Partial<Viewport>): FakeViewport {
  let now: Viewport = { ...VIEWPORT_DEFAULT, ...init };
  const subscribers = new Set<(v: Viewport) => void>();
  return {
    current: () => now,
    emit(v) {
      now = { ...now, ...v };
      for (const cb of Array.from(subscribers)) cb(now);
    },
    subscribe(cb): Cancel {
      const entry = (v: Viewport): void => cb(v);
      subscribers.add(entry);
      cb(now);
      return () => {
        subscribers.delete(entry);
      };
    },
  };
}

// ui-contracts/testing/viewport (neutral): a ViewportSource the test drives.

import type { Cancel } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";
import { deepFreeze, freezeAll } from "../frozen.ts";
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

/** Every length of a viewport is a finite number of px, 0 or more; a fake given another is a bug in the test. */
function checked(v: Viewport): Viewport {
  const lengths: readonly [string, unknown][] = [
    ["height", v.height],
    ["offsetTop", v.offsetTop ?? 0],
    ["keyboard", v.keyboard],
    ["corner", v.corner],
    ["safe.top", v.safe.top],
    ["safe.right", v.safe.right],
    ["safe.bottom", v.safe.bottom],
    ["safe.left", v.safe.left],
  ];
  for (const [name, value] of lengths) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new InvariantError(
        `fakeViewport: ${name} ${String(value)} is not a finite number of px, 0 or more`,
      );
  }
  return v;
}

/**
 * A fake ViewportSource starting at `init` over VIEWPORT_DEFAULT. A length that is negative or not finite, in
 * `init` or `emit`, throws InvariantError.
 */
export function fakeViewport(init?: Partial<Viewport>): FakeViewport {
  let now: Viewport = checked({ ...VIEWPORT_DEFAULT, ...init });
  const subscribers = new Set<(v: Viewport) => void>();
  return {
    current: () => now,
    emit(v) {
      now = checked({ ...now, ...v });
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

deepFreeze(VIEWPORT_DEFAULT);

freezeAll(VIEWPORT_DEFAULT);

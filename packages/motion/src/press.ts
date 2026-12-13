// Press frames: how a pressed element looks after it has been held for some time. A control
// swells about its centre on the press-in spring; controls and rows show a highlight that fades in
// and deepens to full strength once the press is held past LONG_PRESS_MS. A lens draws its own
// effect. Reduced motion is the renderer's choice: it does not call this.

import { BLOOM, LONG_PRESS_MS, PRESS, SPRINGS } from "./calibration.ts";
import { known } from "./closed.ts";
import { round4 } from "./round.ts";
import { stepSpring } from "./spring.ts";

export const PRESS_KINDS = ["control", "row", "lens"] as const;
export type PressKind = (typeof PRESS_KINDS)[number];
Object.freeze(PRESS_KINDS); // a closed set no importer may change

/** The scale a pressed control swells toward: min(maxScale, 1 + grow / long side). */
function swellTarget(kind: PressKind, w: number, h: number): number {
  const spec = PRESS[kind];
  const long = Math.max(w, h);
  if (spec.grow === 0 || !(long > 0)) return 1;
  return Math.min(spec.maxScale, 1 + spec.grow / long);
}

/** The frame of a press held for heldMs on an element of the given size (px). */
export function pressFrame(
  kind: PressKind,
  size: { readonly w: number; readonly h: number },
  heldMs: number,
): { readonly scale: number; readonly highlight: number } {
  known(PRESS_KINDS, kind, "press kind");
  const t = Math.max(0, heldMs);
  const target = swellTarget(kind, size.w, size.h);
  const scale = target === 1 ? 1 : stepSpring({ x: 1, v: 0 }, target, SPRINGS.pressIn, t).x;
  const peak = PRESS[kind].highlight;
  let highlight = 0;
  if (peak > 0) {
    const fadeIn = stepSpring(
      { x: 0, v: 0 },
      peak,
      SPRINGS.highlightIn,
      Math.min(t, LONG_PRESS_MS),
    );
    highlight =
      t <= LONG_PRESS_MS
        ? fadeIn.x
        : stepSpring(fadeIn, 1, SPRINGS.highlightHold, t - LONG_PRESS_MS).x;
  }
  return { scale: round4(scale), highlight: round4(highlight) };
}

/**
 * How far a row's press bloom reaches from the finger at (x, y) on a w × h element: the farthest
 * corner, times BLOOM.reachPad. The bloom grows from BLOOM.radiusStart of it.
 */
export function bloomReach(w: number, h: number, x: number, y: number): number {
  return round4(Math.hypot(Math.max(x, w - x), Math.max(y, h - y)) * BLOOM.reachPad);
}

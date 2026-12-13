// Where a swipe row's actions sit while the row is open: circles (or pads) that appear one by one as
// the row clears them, or the wide screen's full-height blocks that the row slides over. The edge
// action (index 0, outermost) widens past rest and, once armed, fills the space the row reveals.

import { SWIPE_ACTIONS } from "./calibration.ts";
import { known } from "./closed.ts";
import { round4 } from "./round.ts";

export const SWIPE_ACTION_SHAPES = ["circle", "capsule", "pad"] as const;
export type SwipeActionShape = (typeof SWIPE_ACTION_SHAPES)[number];
Object.freeze(SWIPE_ACTION_SHAPES); // a closed set no importer may change

/** One action's frame. */
export interface SwipeActionPlacement {
  /** Width (px): the action's size, wider for the edge action past rest or armed. */
  readonly width: number;
  /** 0.55 growing to 1 as the row reveals a circle; 1 for a block. */
  readonly scale: number;
  /** 0 growing to 1 as the row reveals a circle; 1 for a block. */
  readonly opacity: number;
}

/** The action's size (px) on a row of the given height: full on a tall row, smaller on a short one. */
export function swipeActionSize(height: number, shape: SwipeActionShape = "circle"): number {
  const A = SWIPE_ACTIONS;
  if (known(SWIPE_ACTION_SHAPES, shape, "swipe action shape") === "pad") return A.padWidth;
  if (shape === "capsule" || height >= A.labelRow) return A.circle;
  return Math.max(A.shortMin, Math.min(A.shortMax, height - A.shortPad));
}

/** The offset (px) at which count actions of size c rest open: inset, actions and gaps, inset. */
export function swipeRest(count: number, c: number): number {
  const A = SWIPE_ACTIONS;
  return count <= 0 ? 0 : 2 * A.inset + count * c + (count - 1) * A.gap;
}

/** Each action of one side, outermost first, while the row is offset px open. */
export function swipeActionLayout(
  count: number,
  c: number,
  offset: number,
  armed: boolean,
): SwipeActionPlacement[] {
  const A = SWIPE_ACTIONS;
  const rest = swipeRest(count, c);
  return Array.from({ length: Math.max(0, count) }, (_, i) => {
    const start = A.inset + i * (c + A.gap);
    const f = Math.max(0, Math.min(1, (offset - start) / c));
    let width = c;
    if (i === 0) {
      width = armed
        ? Math.max(c, offset - 2 * A.inset - (count - 1) * (c + A.gap))
        : c + Math.max(0, offset - rest);
    }
    return { width: round4(width), scale: round4(0.55 + 0.45 * f), opacity: round4(f) };
  });
}

/** The offset (px) at which count blocks rest open. */
export function swipeBlockRest(count: number): number {
  return Math.max(0, count) * SWIPE_ACTIONS.blockWidth;
}

/** Each block of one side, outermost first, while the row is offset px open. */
export function swipeBlockLayout(
  count: number,
  offset: number,
  armed: boolean,
): SwipeActionPlacement[] {
  const W: number = SWIPE_ACTIONS.blockWidth;
  const rest = swipeBlockRest(count);
  return Array.from({ length: Math.max(0, count) }, (_, i) => {
    let width = W;
    if (i === 0) {
      width = armed ? Math.max(W, offset - (count - 1) * W) : W + Math.max(0, offset - rest);
    }
    return { width: round4(width), scale: 1, opacity: 1 };
  });
}

// A sheet's frame against the visual viewport. Every position is the sheet's top edge in px from the
// top of the visual viewport; smaller is taller. The large detent sits just under the safe-area top,
// the medium one at half the viewport, and a dismissed sheet's top is at the viewport's foot. Between
// the medium and large tops the sheet grows from a floating card (inset, all corners round) into the
// edge-to-edge large sheet; below its lowest detent it keeps that shape and slides.

import { SHEET_FRAME } from "./calibration.ts";
import { known } from "./closed.ts";
import { round4 } from "./round.ts";

export const SHEET_DETENTS = ["medium", "large"] as const;
export type SheetDetent = (typeof SHEET_DETENTS)[number];
Object.freeze(SHEET_DETENTS); // a closed set no importer may change

/** What the sheet sits in, px. */
export interface SheetViewport {
  /** The visual viewport's height (it shrinks while the keyboard is up). */
  readonly height: number;
  /** Layout-viewport px below the visual viewport (the keyboard), at least 0. */
  readonly keyboard: number;
  readonly safeTop: number;
  readonly safeBottom: number;
}

/** The detents' tops; a sheet without a medium detent never floats. */
export interface SheetDetentTops {
  readonly large: number;
  readonly medium: number | null;
}

/** One frame of a sheet. */
export interface SheetFrame {
  readonly height: number;
  /** Side inset, left and right. */
  readonly inset: number;
  /** Gap above the viewport's foot, the keyboard excluded. */
  readonly gap: number;
  /** The bottom corners' radius; the top corners are always SHEET_FRAME.radius. */
  readonly bottomRadius: number;
  /** Extra downward translation: the sheet sliding toward dismissal. */
  readonly translate: number;
  /** Scrim opacity, 1 at rest. */
  readonly scrim: number;
}

/** A floating sheet's gap to the viewport's foot: it clears the home indicator and rides a keyboard. */
export function floatGap(vp: SheetViewport): number {
  if (vp.keyboard > 0) return SHEET_FRAME.floatGapMin;
  return Math.max(SHEET_FRAME.floatGapMin, Math.round(vp.safeBottom / 2));
}

/** The large detent's top. */
export function largeTop(vp: SheetViewport): number {
  return Math.round(vp.safeTop + SHEET_FRAME.largeTopGap);
}

/** The medium detent's top, never above the large one. */
export function mediumTop(vp: SheetViewport): number {
  return Math.max(largeTop(vp), Math.round(vp.height * SHEET_FRAME.mediumRatio));
}

/** A named detent's top. */
export function detentTop(detent: SheetDetent, vp: SheetViewport): number {
  return known(SHEET_DETENTS, detent, "sheet detent") === "large" ? largeTop(vp) : mediumTop(vp);
}

/** Scrim opacity for a top at y: full at the lowest detent, clear at the viewport's foot. */
export function scrimFor(y: number, low: number, viewportHeight: number): number {
  if (y <= low) return 1;
  const span = viewportHeight - low;
  return span <= 0 ? 0 : round4(Math.max(0, 1 - (y - low) / span));
}

/**
 * The frame of a sheet whose top is at y. Above the large detent it stretches (the caller
 * rubber-bands y, with sheetDrag).
 */
export function detentFrame(y: number, detents: SheetDetentTops, vp: SheetViewport): SheetFrame {
  const low = detents.medium ?? detents.large;
  const shapeY = Math.min(y, low);
  const p =
    detents.medium === null || detents.medium <= detents.large
      ? 1
      : Math.min(1, Math.max(0, (detents.medium - shapeY) / (detents.medium - detents.large)));
  const gap = floatGap(vp) * (1 - p);
  return {
    height: round4(Math.max(0, vp.height - shapeY - gap)),
    inset: round4(SHEET_FRAME.floatInset * (1 - p)),
    gap: round4(gap),
    bottomRadius: round4(SHEET_FRAME.radius * (1 - p)),
    translate: round4(Math.max(0, y - low)),
    scrim: scrimFor(y, low, vp.height),
  };
}

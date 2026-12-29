// The sheet stack inside one surface: which open sheet is on top, what Escape and the shared scrim dismiss,
// and where focus goes when a sheet closes. Pure: (state, event) -> { state, effects }, like motion's
// swipeStep. The sheet's owner holds `open`, so a dismissal is an effect the owner answers with "close".
// Back presses go through the app-wide stack instead (LayerHost in layers.ts), which app-shell owns. It orders
// its sheet entries with compareSheetLayers.

import { InvariantError } from "@keel-kit/result/invariant";
import type { AnchorRef } from "./anchor.ts";
import { CONTRACTS, type Variant } from "./contracts.ts";
import { freezeAll } from "./frozen.ts";
import { checkAnchor, checkCount, checkFlag, checkStep, shown } from "./reducer-input.ts";

/**
 * The rank a sheet takes when its props give none: `base` for every kind but confirm, which outranks the sheets
 * it asks about. Its keys are ranks, not sheet kinds (those are CONTRACTS.sheet.variants).
 */
export const SHEET_RANK = { base: 0, confirm: 1 } as const;

/** A sheet's rank: its own, else SHEET_RANK by kind. A rank that is not a finite number throws InvariantError. */
export function sheetRank(kind: Variant<"sheet">, rank?: number): number {
  if (rank !== undefined) {
    if (typeof rank !== "number" || !Number.isFinite(rank))
      throw new InvariantError(`sheetRank: rank ${shown(rank)} is not finite`);
    return rank;
  }
  return kind === "confirm" ? SHEET_RANK.confirm : SHEET_RANK.base;
}

/** What orders two layers: the rank, then the opening order. */
export interface RankedLayer {
  readonly rank: number;
  /** The opening order: a later layer of equal rank sits above. */
  readonly seq: number;
}

/**
 * Orders layers bottom to top: a higher rank is above, and among equal ranks the later opened is above.
 * Negative when a is below b. app-shell's layer reducer sorts its sheet entries with it.
 */
export function compareSheetLayers(a: RankedLayer, b: RankedLayer): number {
  return a.rank === b.rank ? a.seq - b.seq : a.rank - b.rank;
}

/** One open sheet. */
export interface SheetLayer extends RankedLayer {
  readonly id: string;
  readonly kind: Variant<"sheet">;
  /** false: Escape, the scrim and a drag never dismiss it; only its own buttons close it. */
  readonly dismissible: boolean;
  /** What it grew out of; focus returns there when it closes. */
  readonly source: AnchorRef | null;
}

export interface SheetLayerState {
  /** Open sheets, bottom to top. */
  readonly layers: readonly SheetLayer[];
  /** The next opening order number. */
  readonly next: number;
}

export const SHEET_LAYERS_EMPTY: SheetLayerState = { layers: [], next: 0 };

export type SheetLayerEvent =
  /** A sheet opened, or an open sheet's props changed (its place in the opening order is kept). */
  | {
      readonly type: "open";
      readonly id: string;
      readonly kind: Variant<"sheet">;
      readonly rank?: number;
      readonly dismissible?: boolean;
      readonly source?: AnchorRef;
    }
  /** The owner closed a sheet (its `open` became false). */
  | { readonly type: "close"; readonly id: string }
  /** Escape was pressed while a sheet had focus. */
  | { readonly type: "escape" }
  /** The shared scrim was pressed. */
  | { readonly type: "scrim" }
  /** A sheet's drag or its close control asked to dismiss it. */
  | { readonly type: "request"; readonly id: string };

export type SheetLayerEffect =
  /** Ask this sheet's owner to dismiss it (onDismiss); the owner answers with "close". */
  | { readonly type: "dismiss"; readonly id: string }
  /** Move focus back to the anchor a closed sheet grew out of. */
  | { readonly type: "focus-source"; readonly anchor: AnchorRef }
  /**
   * Move focus into this sheet: an open sheet that became the top, because the one above it closed without a
   * source or because an "open" changed a rank. A sheet that becomes the top as it opens takes focus by its own
   * initialFocus instead, so its opening gives no effect.
   */
  | { readonly type: "focus-layer"; readonly id: string };

export interface SheetLayerStep {
  readonly state: SheetLayerState;
  readonly effects: readonly SheetLayerEffect[];
}

/** The top sheet, or undefined when none is open. */
export function topSheet(s: SheetLayerState): SheetLayer | undefined {
  return s.layers.at(-1);
}

/**
 * The sheet the one shared scrim is drawn under: the lowest open sheet, so stacked sheets dim the page once.
 * Every sheet below the top is inert.
 */
export function sheetScrimOwner(s: SheetLayerState): SheetLayer | undefined {
  return s.layers[0];
}

function dismissTop(s: SheetLayerState): SheetLayerStep {
  const top = topSheet(s);
  // A non-dismissible top swallows the key or press: nothing below it is dismissed instead.
  if (top === undefined || !top.dismissible) return { state: s, effects: [] };
  return { state: s, effects: [{ type: "dismiss", id: top.id }] };
}

/**
 * One step of the sheet stack. A state or event that is not an object, a state without its layers list or
 * opening counter, an event of unknown type, an id that is not a non-empty string, an unknown sheet kind, a rank
 * that is not finite, a `dismissible` that is not a boolean or a `source` that is not an AnchorRef, from an
 * untyped caller, throws InvariantError.
 */
export function sheetLayerReducer(s: SheetLayerState, e: SheetLayerEvent): SheetLayerStep {
  checkStep("sheetLayerReducer", s, e, ["open", "close", "request"]);
  if (!Array.isArray(s.layers))
    throw new InvariantError(
      "sheetLayerReducer: state has no layers list; start from SHEET_LAYERS_EMPTY",
    );
  checkCount("sheetLayerReducer", "next", s.next);
  switch (e.type) {
    case "open": {
      checkFlag("sheetLayerReducer", "dismissible", e.dismissible);
      if (e.source !== undefined) checkAnchor("sheetLayerReducer", "source", e.source);
      if (!(CONTRACTS.sheet.variants as readonly unknown[]).includes(e.kind))
        throw new InvariantError(
          `sheetLayerReducer: sheet kind ${JSON.stringify(e.kind)} is not one of ${CONTRACTS.sheet.variants.join(", ")}`,
        );
      const existing = s.layers.find((l) => l.id === e.id);
      const layer: SheetLayer = {
        id: e.id,
        kind: e.kind,
        rank: sheetRank(e.kind, e.rank),
        seq: existing?.seq ?? s.next,
        dismissible: e.dismissible ?? true,
        source: e.source ?? null,
      };
      const layers = [...s.layers.filter((l) => l.id !== e.id), layer].toSorted(compareSheetLayers);
      const before = topSheet(s);
      const after = layers.at(-1);
      // A rank change can lift an open sheet over the top, or drop the top below another: focus follows the top.
      const raised =
        after !== undefined &&
        after.id !== before?.id &&
        (after.id !== e.id || existing !== undefined);
      return {
        state: { layers, next: existing === undefined ? s.next + 1 : s.next },
        effects: raised ? [{ type: "focus-layer", id: after.id }] : [],
      };
    }
    case "close": {
      const closing = s.layers.find((l) => l.id === e.id);
      if (closing === undefined) return { state: s, effects: [] };
      const wasTop = topSheet(s)?.id === e.id;
      const layers = s.layers.filter((l) => l.id !== e.id);
      const state = { layers, next: s.next };
      if (!wasTop) return { state, effects: [] };
      if (closing.source !== null)
        return { state, effects: [{ type: "focus-source", anchor: closing.source }] };
      const below = layers.at(-1);
      return {
        state,
        effects: below === undefined ? [] : [{ type: "focus-layer", id: below.id }],
      };
    }
    case "escape":
    case "scrim":
      return dismissTop(s);
    case "request": {
      const top = topSheet(s);
      if (top === undefined || top.id !== e.id) return { state: s, effects: [] };
      return dismissTop(s);
    }
    default: {
      const unknown: unknown = (e as { readonly type: unknown }).type;
      throw new InvariantError(`sheetLayerReducer: unknown event ${JSON.stringify(unknown)}`);
    }
  }
}

freezeAll(SHEET_RANK, SHEET_LAYERS_EMPTY);

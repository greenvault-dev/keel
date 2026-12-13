// The sheet stack inside one surface: which open sheet is on top, what Escape and the shared scrim dismiss,
// and where focus goes when a sheet closes. Pure: (state, event) -> { state, effects }, like motion's
// swipeStep. The sheet's owner holds `open`, so a dismissal is an effect the owner answers with "close".
// The history-driven layer stack across a whole app (drawers, docks, back presses) is app-shell's; it orders
// its sheet entries with compareSheetLayers.

import { InvariantError } from "@keel-kit/result/invariant";
import type { AnchorRef } from "./anchor.ts";
import type { Variant } from "./contracts.ts";

/** The rank a sheet takes when its props give none; a confirm outranks the sheets it asks about. */
export const SHEET_RANK = { default: 0, confirm: 1 } as const;

/** A sheet's rank: its own, else SHEET_RANK by kind. */
export function sheetRank(kind: Variant<"sheet">, rank?: number): number {
  if (rank !== undefined) {
    if (!Number.isFinite(rank)) throw new InvariantError(`sheet rank ${rank} is not finite`);
    return rank;
  }
  return kind === "confirm" ? SHEET_RANK.confirm : SHEET_RANK.default;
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
  /** Move focus into this sheet, the new top after the one above it closed without a source. */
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

/** One step of the sheet stack. An event of unknown type, from an untyped caller, throws InvariantError. */
export function sheetLayerReducer(s: SheetLayerState, e: SheetLayerEvent): SheetLayerStep {
  switch (e.type) {
    case "open": {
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
      return {
        state: { layers, next: existing === undefined ? s.next + 1 : s.next },
        effects: [],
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

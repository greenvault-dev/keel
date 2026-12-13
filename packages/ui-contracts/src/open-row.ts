// One swiped-open row at a time. A row that opens sends the one open before it back to rest; a press
// elsewhere or a scroll puts the open row away. Pure: (state, event) -> { state, effects }.

import type { SwipeSide } from "@keel-kit/motion";
import { InvariantError } from "@keel-kit/result/invariant";
import { freezeAll } from "./frozen.ts";

export interface OpenRowState {
  readonly open: { readonly id: string; readonly side: SwipeSide } | null;
}

export const OPEN_ROW_NONE: OpenRowState = { open: null };

export type OpenRowEvent =
  /** A row settled open on a side. */
  | { readonly type: "open"; readonly id: string; readonly side: SwipeSide }
  /** A row went back to rest on its own (a tap on it, a swipe back). */
  | { readonly type: "close"; readonly id: string }
  /** A press landed outside the open row, or something holding it scrolled. */
  | { readonly type: "away" }
  /** A row committed its edge action and left, or lost its actions, or unmounted. */
  | { readonly type: "gone"; readonly id: string };

/** Send this row back to rest. */
export interface OpenRowEffect {
  readonly type: "close";
  readonly id: string;
}

export interface OpenRowStep {
  readonly state: OpenRowState;
  readonly effects: readonly OpenRowEffect[];
}

const same = (s: OpenRowState): OpenRowStep => ({ state: s, effects: [] });

/** One step of the open-row slot. An event of unknown type, from an untyped caller, throws InvariantError. */
export function openRowReducer(s: OpenRowState, e: OpenRowEvent): OpenRowStep {
  switch (e.type) {
    case "open": {
      const previous = s.open;
      const state: OpenRowState = { open: { id: e.id, side: e.side } };
      if (previous === null || previous.id === e.id) return { state, effects: [] };
      return { state, effects: [{ type: "close", id: previous.id }] };
    }
    case "close":
    case "gone":
      return s.open?.id === e.id ? { state: OPEN_ROW_NONE, effects: [] } : same(s);
    case "away":
      return s.open === null
        ? same(s)
        : { state: OPEN_ROW_NONE, effects: [{ type: "close", id: s.open.id }] };
    default: {
      const unknown: unknown = (e as { readonly type: unknown }).type;
      throw new InvariantError(`openRowReducer: unknown event ${JSON.stringify(unknown)}`);
    }
  }
}

freezeAll(OPEN_ROW_NONE);

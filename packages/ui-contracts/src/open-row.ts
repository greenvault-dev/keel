// One swiped-open row at a time. A row that opens sends the one open before it back to rest; a press
// elsewhere or a scroll puts the open row away. Pure: (state, event) -> { state, effects }.

import { SWIPE_SIDES, type SwipeSide } from "@keel-kit/motion";
import { InvariantError } from "@keel-kit/result/invariant";
import { freezeAll } from "./frozen.ts";
import { checkSlot, checkStep } from "./reducer-input.ts";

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

/**
 * One step of the open-row slot. A state or event that is not an object, a state without its open slot, an
 * event of unknown type, an id that is not a non-empty string or a side that is not a SwipeSide (lead, trail), from an untyped caller, throws
 * InvariantError.
 */
export function openRowReducer(s: OpenRowState, e: OpenRowEvent): OpenRowStep {
  checkStep("openRowReducer", s, e, ["open", "close", "gone"]);
  checkSlot("openRowReducer", "open", s.open);
  switch (e.type) {
    case "open": {
      const side: unknown = e.side;
      if (typeof side !== "string" || !(SWIPE_SIDES as readonly string[]).includes(side))
        throw new InvariantError(
          `openRowReducer: side ${JSON.stringify(side) ?? String(side)} is not one of ${SWIPE_SIDES.join(", ")}`,
        );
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

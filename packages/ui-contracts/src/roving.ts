// Roving focus in a composite widget (a segmented control, a tab strip, a menu, a listbox, a toolbar): which
// item an arrow, Home or End key moves to. Pure; the renderer moves focus and tabindex.

import { InvariantError } from "@keel-kit/result/invariant";

/** The axis whose arrow keys move: horizontal (Left and Right), vertical (Up and Down) or both. */
export type RovingOrientation = "horizontal" | "vertical" | "both";

export interface RovingInput {
  /** The focused item's index; -1 when none is focused yet. */
  readonly index: number;
  /** Whether each item is disabled; its length is the item count. Disabled items are skipped. */
  readonly disabled: readonly boolean[];
  /** The key's `key` value: ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Home or End. */
  readonly key: string;
  readonly orientation: RovingOrientation;
  /** Past the last item, wrap to the first (and back); otherwise stay at the end. */
  readonly wrap: boolean;
  /** The reading direction: in "rtl", ArrowLeft moves forward. */
  readonly dir?: "ltr" | "rtl";
}

function step(
  key: string,
  orientation: RovingOrientation,
  rtl: boolean,
): -1 | 1 | "first" | "last" | null {
  if (key === "Home") return "first";
  if (key === "End") return "last";
  const horizontal = orientation !== "vertical";
  const vertical = orientation !== "horizontal";
  if (horizontal && key === "ArrowRight") return rtl ? -1 : 1;
  if (horizontal && key === "ArrowLeft") return rtl ? 1 : -1;
  if (vertical && key === "ArrowDown") return 1;
  if (vertical && key === "ArrowUp") return -1;
  return null;
}

/**
 * The index the key moves focus to, or null when the key is not a roving key here (the renderer lets it
 * through) or no enabled item exists. A move past the end wraps or stays, by `wrap`.
 */
export function roving(o: RovingInput): number | null {
  const count = o.disabled.length;
  if (!Number.isInteger(o.index) || o.index < -1 || o.index >= count)
    throw new InvariantError(`roving: index ${o.index} is outside -1..${count - 1}`);
  const move = step(o.key, o.orientation, o.dir === "rtl");
  if (move === null) return null;
  const enabled = (i: number): boolean => o.disabled[i] === false;
  if (move === "first" || move === "last") {
    const order = [...o.disabled.keys()];
    if (move === "last") order.reverse();
    return order.find(enabled) ?? null;
  }
  let i = o.index === -1 ? (move === 1 ? -1 : count) : o.index;
  for (let tries = 0; tries < count; tries += 1) {
    i += move;
    if (i < 0 || i >= count) {
      if (!o.wrap) return o.index === -1 || !enabled(o.index) ? null : o.index;
      i = (i + count) % count;
    }
    if (enabled(i)) return i;
  }
  return null;
}

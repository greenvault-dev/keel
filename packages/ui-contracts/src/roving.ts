// Roving focus in a composite widget (a segmented control, a tab strip, a menu, a listbox, a toolbar): which
// item an arrow, Home or End key moves to. Pure; the renderer moves focus and tabindex.

import { InvariantError } from "@keel-kit/result/invariant";
import { freezeAll } from "./frozen.ts";
import { checkFlag, shown } from "./reducer-input.ts";

/** The axis whose arrow keys move: horizontal (Left and Right), vertical (Up and Down) or both. */
export const ROVING_ORIENTATIONS = ["horizontal", "vertical", "both"] as const;
export type RovingOrientation = (typeof ROVING_ORIENTATIONS)[number];

export interface RovingInput {
  /**
   * The focused item's index; -1 when none is focused yet. An index at or past the end (the list shrank under
   * the focused item before the renderer moved focus) counts as just past the last item.
   */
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
 * through) or no enabled item exists. A move past the end wraps or stays, by `wrap`. From an index past the end
 * (a stale index after the list shrank), a backward key moves to the last enabled item and a forward key wraps
 * to the first or, without `wrap`, stays on the last. An index that is not an integer, or is below -1, a
 * `disabled` that is not a list of booleans, an orientation or dir outside its set or a `wrap` that is not a
 * boolean is a bug in the caller and throws InvariantError.
 */
export function roving(o: RovingInput): number | null {
  if (typeof o !== "object" || o === null)
    throw new InvariantError(`roving: input ${String(o)} is not an object`);
  if (!Number.isInteger(o.index) || o.index < -1)
    throw new InvariantError(`roving: index ${shown(o.index)} is not an integer of -1 or more`);
  if (!Array.isArray(o.disabled) || o.disabled.some((d) => typeof d !== "boolean"))
    throw new InvariantError(`roving: disabled ${shown(o.disabled)} is not a list of booleans`);
  if (typeof o.key !== "string")
    throw new InvariantError(`roving: key ${shown(o.key)} is not a string`);
  if (!(ROVING_ORIENTATIONS as readonly unknown[]).includes(o.orientation))
    throw new InvariantError(
      `roving: orientation ${shown(o.orientation)} is not one of ${ROVING_ORIENTATIONS.join(", ")}`,
    );
  checkFlag("roving", "wrap", o.wrap, false);
  if (o.dir !== undefined && o.dir !== "ltr" && o.dir !== "rtl")
    throw new InvariantError(`roving: dir ${shown(o.dir)} is not ltr or rtl`);
  const count = o.disabled.length;
  const move = step(o.key, o.orientation, o.dir === "rtl");
  if (move === null) return null;
  const enabled = (i: number): boolean => o.disabled[i] === false;
  const first = (): number | null => [...o.disabled.keys()].find(enabled) ?? null;
  const last = (): number | null => [...o.disabled.keys()].toReversed().find(enabled) ?? null;
  if (move === "first") return first();
  if (move === "last") return last();
  const stale = o.index >= count;
  if (stale && move === 1) return o.wrap ? first() : last();
  const none = o.index === -1 || stale;
  let i = none ? (move === 1 ? -1 : count) : o.index;
  for (let tries = 0; tries < count; tries += 1) {
    i += move;
    if (i < 0 || i >= count) {
      if (!o.wrap) return none || !enabled(o.index) ? null : o.index;
      i = (i + count) % count;
    }
    if (enabled(i)) return i;
  }
  return null;
}

freezeAll(ROVING_ORIENTATIONS);

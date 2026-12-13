// The kernel's closed sets are frozen: an importer cannot change a set every component shares.
import { describe, expect, it } from "vitest";
import { MORPH_KINDS } from "../src/calibration.ts";
import { PRESS_KINDS } from "../src/press.ts";
import { HAPTIC_KINDS } from "../src/seams.ts";
import { SHEET_DETENTS } from "../src/sheet-frame.ts";
import { SWIPE_SIDES } from "../src/swipe.ts";
import { SWIPE_ACTION_SHAPES } from "../src/swipe-actions.ts";

describe("the kernel's closed sets", () => {
  it.each([
    ["MORPH_KINDS", MORPH_KINDS],
    ["PRESS_KINDS", PRESS_KINDS],
    ["HAPTIC_KINDS", HAPTIC_KINDS],
    ["SHEET_DETENTS", SHEET_DETENTS],
    ["SWIPE_ACTION_SHAPES", SWIPE_ACTION_SHAPES],
    ["SWIPE_SIDES", SWIPE_SIDES],
  ] as const)("freezes %s", (_name, set) => {
    expect(Object.isFrozen(set)).toBe(true);
    expect(() => Reflect.apply(Array.prototype.push, set, ["extra"])).toThrow(TypeError);
  });
});

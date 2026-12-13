import { describe, expect, it } from "vitest";
import { catalogue } from "../src/catalogue.ts";
import {
  ACTION_COMMITS,
  COMPOSER_RETURN,
  CONTRACTS,
  composerReturn,
  isPrimitiveId,
  isRecipeValue,
  NOTICE_MS,
  PRIMITIVE_IDS,
  RECIPE_PRESETS,
  RECIPE_SCHEMAS,
  RECIPE_VALUES,
  SHEET_LAYERS_EMPTY,
} from "../src/index.ts";
import { SAMPLE_REGISTRY, SPECIMENS } from "../src/specimens.ts";
import { VIEWPORT_DEFAULT } from "../src/testing/viewport.ts";

/** Mutates a table through an untyped reference, as a JavaScript caller would. */
function mutate(change: () => void): unknown {
  try {
    change();
    return null;
  } catch (e) {
    return e;
  }
}

describe("the exported tables", () => {
  it("are frozen all the way down", () => {
    for (const table of [
      PRIMITIVE_IDS,
      CONTRACTS,
      CONTRACTS.row,
      CONTRACTS.row.states,
      COMPOSER_RETURN.idle.return.hardware.none,
      RECIPE_VALUES.chip.selectedStyle,
      RECIPE_PRESETS.ledger.chip,
      RECIPE_SCHEMAS,
      ACTION_COMMITS,
      NOTICE_MS,
      SHEET_LAYERS_EMPTY.layers,
      SPECIMENS,
      SPECIMENS[0]?.props,
      SAMPLE_REGISTRY.actions,
      VIEWPORT_DEFAULT.safe,
      // Lists tokens and motion own, frozen by their owners.
      CONTRACTS.text.variants,
      CONTRACTS.press.variants,
      RECIPE_VALUES.row.action,
      RECIPE_VALUES.row.lift,
      RECIPE_VALUES.tag.radius,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }
  });

  it("refuse an in-place change, and every reader keeps the closed sets", () => {
    const ctx = {
      composition: "idle",
      sendKey: "return",
      keyboard: "hardware",
      modifier: "none",
      caret: "text",
    } as const;
    const before = composerReturn(ctx);
    const errors = [
      mutate(() => Reflect.apply(Array.prototype.sort, CONTRACTS.row.states, [])),
      mutate(() => Reflect.apply(Array.prototype.push, RECIPE_VALUES.chip.selectedStyle, ["neon"])),
      mutate(() => Reflect.apply(Array.prototype.push, PRIMITIVE_IDS, ["carousel"])),
    ];
    for (const e of errors) expect(e).toBeInstanceOf(TypeError);
    expect(Reflect.set(COMPOSER_RETURN.idle.return.hardware.none, "text", "newline")).toBe(false);
    expect(composerReturn(ctx)).toBe(before);
    expect(isRecipeValue("chip", "selectedStyle", "neon")).toBe(false);
    expect(isPrimitiveId("carousel")).toBe(false);
    expect(catalogue().primitives.find((p) => p.id === "row")?.states[0]).toBe("rest");
  });

  it("keep every recipe schema in agreement with the values, after a caller tries to swap one", () => {
    const loose = RECIPE_SCHEMAS.row;
    expect(Reflect.set(RECIPE_SCHEMAS, "chip", loose)).toBe(false);
    expect(Reflect.defineProperty(RECIPE_SCHEMAS, "carousel", { value: loose })).toBe(false);
    expect(RECIPE_SCHEMAS.chip.safeParse({ shape: "blob", evil: 1 }).success).toBe(false);
    expect(RECIPE_SCHEMAS.chip.safeParse(RECIPE_PRESETS.ledger.chip).success).toBe(true);
  });
});

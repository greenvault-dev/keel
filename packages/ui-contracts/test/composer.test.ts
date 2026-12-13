import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import {
  COMPOSER_RETURN,
  composerReturn,
  RETURN_CARETS,
  RETURN_COMPOSITIONS,
  RETURN_KEYBOARDS,
  RETURN_MODIFIERS,
  type ReturnAction,
  type ReturnContext,
  returnModifier,
  SEND_KEYS,
} from "../src/index.ts";

/** Every context, in table order. */
const ALL: readonly ReturnContext[] = RETURN_COMPOSITIONS.flatMap((composition) =>
  SEND_KEYS.flatMap((sendKey) =>
    RETURN_KEYBOARDS.flatMap((keyboard) =>
      RETURN_MODIFIERS.flatMap((modifier) =>
        RETURN_CARETS.map((caret) => ({ composition, sendKey, keyboard, modifier, caret })),
      ),
    ),
  ),
);

// The policy, cell by cell, for a person typing (no composition): send key, keyboard, modifier, caret.
const IDLE: readonly (readonly [string, string, string, string, ReturnAction])[] = [
  ["return", "hardware", "none", "text", "send"],
  ["return", "hardware", "none", "block", "newline"],
  ["return", "hardware", "shift", "text", "newline"],
  ["return", "hardware", "shift", "block", "newline"],
  ["return", "hardware", "alt", "text", "newline"],
  ["return", "hardware", "alt", "block", "newline"],
  ["return", "hardware", "mod", "text", "send"],
  ["return", "hardware", "mod", "block", "send"],
  ["return", "touch", "none", "text", "newline"],
  ["return", "touch", "none", "block", "newline"],
  ["return", "touch", "shift", "text", "newline"],
  ["return", "touch", "shift", "block", "newline"],
  ["return", "touch", "alt", "text", "newline"],
  ["return", "touch", "alt", "block", "newline"],
  ["return", "touch", "mod", "text", "send"],
  ["return", "touch", "mod", "block", "send"],
  ["mod-return", "hardware", "none", "text", "newline"],
  ["mod-return", "hardware", "none", "block", "newline"],
  ["mod-return", "hardware", "shift", "text", "newline"],
  ["mod-return", "hardware", "shift", "block", "newline"],
  ["mod-return", "hardware", "alt", "text", "newline"],
  ["mod-return", "hardware", "alt", "block", "newline"],
  ["mod-return", "hardware", "mod", "text", "send"],
  ["mod-return", "hardware", "mod", "block", "send"],
  ["mod-return", "touch", "none", "text", "newline"],
  ["mod-return", "touch", "none", "block", "newline"],
  ["mod-return", "touch", "shift", "text", "newline"],
  ["mod-return", "touch", "shift", "block", "newline"],
  ["mod-return", "touch", "alt", "text", "newline"],
  ["mod-return", "touch", "alt", "block", "newline"],
  ["mod-return", "touch", "mod", "text", "send"],
  ["mod-return", "touch", "mod", "block", "send"],
];

describe("COMPOSER_RETURN", () => {
  it("has a cell for every context, each one of the actions", () => {
    expect(ALL).toHaveLength(64);
    for (const c of ALL) {
      expect(["send", "newline", "ignore"]).toContain(
        COMPOSER_RETURN[c.composition][c.sendKey][c.keyboard][c.modifier][c.caret],
      );
    }
  });

  it.each(IDLE)(
    "%s on a %s keyboard, %s, in %s: %s",
    (sendKey, keyboard, modifier, caret, want) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture rows use the closed values
      const c = { composition: "idle", sendKey, keyboard, modifier, caret } as ReturnContext;
      expect(composerReturn(c)).toBe(want);
    },
  );

  it("covers every idle cell in the fixture", () => {
    expect(new Set(IDLE.map((row) => row.slice(0, 4).join(" "))).size).toBe(32);
  });

  it("never sends while an input method composes", () => {
    const composing = ALL.filter((c) => c.composition === "composing");
    expect(new Set(composing.map(composerReturn))).toEqual(new Set(["ignore"]));
  });

  it("never sends on a bare Return from a touch keyboard", () => {
    const touch = ALL.filter((c) => c.keyboard === "touch" && c.modifier !== "mod");
    expect(touch.map(composerReturn)).not.toContain("send");
  });
});

describe("composerReturn", () => {
  it.each([
    ["composition", { composition: "typing" }, /unknown composition "typing"/],
    ["send key", { sendKey: "enter" }, /unknown send key "enter"/],
    ["keyboard", { keyboard: "virtual" }, /unknown keyboard "virtual"/],
    ["modifier", { modifier: "meta" }, /unknown modifier "meta"/],
    ["caret", { caret: undefined }, /unknown caret undefined/],
  ])("throws on an unknown %s from an untyped caller", (_name, over, message) => {
    const base = {
      composition: "idle",
      sendKey: "return",
      keyboard: "hardware",
      modifier: "none",
      caret: "text",
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input from an untyped caller
    const call = (): unknown => composerReturn({ ...base, ...over } as ReturnContext);
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(message);
  });
});

describe("returnModifier", () => {
  it.each([
    [{ metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, "mod"],
    [{ metaKey: false, ctrlKey: true, shiftKey: false, altKey: true }, "mod"],
    [{ metaKey: false, ctrlKey: false, shiftKey: true, altKey: true }, "shift"],
    [{ metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, "alt"],
    [{ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, "none"],
  ] as const)("reads %o as %s", (keys, want) => {
    expect(returnModifier(keys)).toBe(want);
  });
});

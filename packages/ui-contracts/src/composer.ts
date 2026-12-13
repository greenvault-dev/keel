// The composer's send key and its Return table. Every renderer asks composerReturn what a Return keydown does,
// so a phone, a desktop and a native shell all follow one policy.

import { InvariantError } from "@keel-kit/result/invariant";
import { freezeAll } from "./frozen.ts";

/** Which key sends a message: Return, or Cmd/Ctrl+Return (then Return makes a new line). */
export const SEND_KEYS = ["return", "mod-return"] as const;
export type SendKey = (typeof SEND_KEYS)[number];

/** What a Return keydown in the composer does. "ignore": the key belongs to an input method. */
export const RETURN_ACTIONS = ["send", "newline", "ignore"] as const;
export type ReturnAction = (typeof RETURN_ACTIONS)[number];

/**
 * The modifier half of a Return keydown, reduced to one. "mod" is the platform's command modifier (Cmd where
 * the keyboard has it, Ctrl elsewhere). When several are held, mod wins, then shift, then alt (returnModifier).
 */
export const RETURN_MODIFIERS = ["none", "shift", "alt", "mod"] as const;
export type ReturnModifier = (typeof RETURN_MODIFIERS)[number];

/**
 * The keyboard the Return came from. "touch" is an on-screen keyboard, whose Return always writes a line (the
 * Send button sends); "hardware" is a physical keyboard. A web renderer that cannot tell reads a coarse primary
 * pointer as "touch".
 */
export const RETURN_KEYBOARDS = ["touch", "hardware"] as const;
export type ReturnKeyboard = (typeof RETURN_KEYBOARDS)[number];

/** Whether an input method is composing (a dead key, a kana conversion) when the Return arrives. */
export const RETURN_COMPOSITIONS = ["idle", "composing"] as const;
export type ReturnComposition = (typeof RETURN_COMPOSITIONS)[number];

/** Where the caret sits: in plain text, or in a block whose Return writes a line (a code block or a list). */
export const RETURN_CARETS = ["text", "block"] as const;
export type ReturnCaret = (typeof RETURN_CARETS)[number];

/** Everything composerReturn reads about one Return keydown. */
export interface ReturnContext {
  readonly composition: ReturnComposition;
  readonly sendKey: SendKey;
  readonly keyboard: ReturnKeyboard;
  readonly modifier: ReturnModifier;
  readonly caret: ReturnCaret;
}

/** The Return table: composition, send key, keyboard, modifier and caret, total over every combination. */
export type ReturnTable = {
  readonly [C in ReturnComposition]: {
    readonly [S in SendKey]: {
      readonly [K in ReturnKeyboard]: {
        readonly [M in ReturnModifier]: { readonly [P in ReturnCaret]: ReturnAction };
      };
    };
  };
};

const IGNORE = {
  none: { text: "ignore", block: "ignore" },
  shift: { text: "ignore", block: "ignore" },
  alt: { text: "ignore", block: "ignore" },
  mod: { text: "ignore", block: "ignore" },
} as const;

/** A keyboard on which Return always writes a line and only Cmd/Ctrl+Return sends. */
const MOD_SENDS = {
  none: { text: "newline", block: "newline" },
  shift: { text: "newline", block: "newline" },
  alt: { text: "newline", block: "newline" },
  mod: { text: "send", block: "send" },
} as const;

/**
 * What Return does in the composer. While an input method composes, the key is the method's. Cmd/Ctrl+Return
 * always sends. A touch keyboard's Return writes a line whatever the send key. With send key "return" on a
 * hardware keyboard, a bare Return sends, Shift or Alt+Return writes a line, and so does a bare Return inside a
 * code block or a list (an empty list item ends the list first). With "mod-return", Return writes a line.
 */
export const COMPOSER_RETURN: ReturnTable = {
  idle: {
    return: {
      touch: MOD_SENDS,
      hardware: {
        none: { text: "send", block: "newline" },
        shift: { text: "newline", block: "newline" },
        alt: { text: "newline", block: "newline" },
        mod: { text: "send", block: "send" },
      },
    },
    "mod-return": { touch: MOD_SENDS, hardware: MOD_SENDS },
  },
  composing: {
    return: { touch: IGNORE, hardware: IGNORE },
    "mod-return": { touch: IGNORE, hardware: IGNORE },
  },
};

function closed<T extends string>(set: readonly T[], value: unknown, what: string): T {
  if (typeof value === "string" && (set as readonly string[]).includes(value)) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked against the closed set above
    return value as T;
  }
  throw new InvariantError(
    `composerReturn: unknown ${what} ${JSON.stringify(value)}; expected one of ${set.join(", ")}`,
  );
}

/** Reads COMPOSER_RETURN. A value outside a closed set, from an untyped caller, throws InvariantError. */
export function composerReturn(c: ReturnContext): ReturnAction {
  if (typeof c !== "object" || c === null)
    throw new InvariantError("composerReturn: the context must be an object");
  const composition = closed(RETURN_COMPOSITIONS, c.composition, "composition");
  const sendKey = closed(SEND_KEYS, c.sendKey, "send key");
  const keyboard = closed(RETURN_KEYBOARDS, c.keyboard, "keyboard");
  const modifier = closed(RETURN_MODIFIERS, c.modifier, "modifier");
  const caret = closed(RETURN_CARETS, c.caret, "caret");
  return COMPOSER_RETURN[composition][sendKey][keyboard][modifier][caret];
}

/** The modifier of a keydown, by the order composerReturn reads them: mod (meta or ctrl), shift, alt. */
export function returnModifier(e: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}): ReturnModifier {
  if (e.metaKey || e.ctrlKey) return "mod";
  if (e.shiftKey) return "shift";
  if (e.altKey) return "alt";
  return "none";
}

freezeAll(
  SEND_KEYS,
  RETURN_ACTIONS,
  RETURN_MODIFIERS,
  RETURN_KEYBOARDS,
  RETURN_COMPOSITIONS,
  RETURN_CARETS,
  COMPOSER_RETURN,
);

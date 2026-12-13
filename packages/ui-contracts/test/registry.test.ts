import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import {
  defineRegistry,
  edgeArms,
  isConsentKey,
  rowActions,
  rowMenuActions,
  type UiRegistry,
} from "../src/index.ts";
import { registry, table } from "./support/registry.ts";

/** The sample registry with one part replaced, passed as an untyped caller would. */
function withPart(part: Partial<Record<keyof UiRegistry, unknown>>): () => unknown {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input from an untyped caller
  const hostile = { ...table, ...part } as unknown as Parameters<typeof defineRegistry>[0];
  return () => defineRegistry(hostile);
}

const action = (over: Record<string, unknown>): Record<string, unknown> => ({
  label: { data: "Act" },
  icon: "check",
  tone: "accent",
  commit: "open",
  reversal: "retained",
  ...over,
});

describe("defineRegistry", () => {
  it("returns a legal registry unchanged, the same object", () => {
    expect(defineRegistry(table)).toBe(table);
    expect(registry).toBe(table);
  });

  it.each([
    [
      "an edge action that is not reversible",
      {
        actions: { ...registry.actions, wipe: action({ commit: "remove", reversal: "none" }) },
        rowKinds: { edge: { leading: ["wipe"], trailing: [] } },
      },
      /edge action wipe is not reversible/,
    ],
    [
      "reversal none not behind commit confirm",
      { actions: { ...registry.actions, gone: action({ commit: "toggle", reversal: "none" }) } },
      /reversal none without commit confirm/,
    ],
    [
      "more than three actions on a side",
      { rowKinds: { many: { leading: ["pin", "archive", "more", "discard"], trailing: [] } } },
      /at most 3 per side/,
    ],
    [
      "a consent action on a swipe",
      {
        actions: { ...registry.actions, allow: action({}) },
        rowKinds: { ask: { leading: ["allow"], trailing: [] } },
      },
      /consent is never a swipe/,
    ],
    [
      "an action marked consent under a neutral key",
      {
        actions: { ...registry.actions, grant: action({ consent: true }) },
        rowKinds: { ask: { leading: [], trailing: ["grant"] } },
      },
      /consent action grant; consent is never a swipe/,
    ],
    [
      "a consent word in another case",
      {
        actions: { ...registry.actions, Allow: action({}) },
        rowKinds: { ask: { leading: ["Allow"], trailing: [] } },
      },
      /consent action Allow/,
    ],
    [
      "a consent word as a part of the key",
      {
        actions: { ...registry.actions, approveAll: action({}) },
        rowKinds: { ask: { leading: [], trailing: ["approveAll"] } },
      },
      /consent action approveAll/,
    ],
    [
      "a consent marker that is not true",
      { actions: { ...registry.actions, odd: action({ consent: "yes" }) } },
      /consent "yes"/,
    ],
    [
      "duplicate state codes in a domain",
      {
        states: {
          job: {
            a: { word: { data: "A" }, code: "X", tone: "neutral", activity: "none" },
            b: { word: { data: "B" }, code: "X", tone: "neutral", activity: "none" },
          },
        },
      },
      /gives code "X" to both a and b/,
    ],
    [
      "a row kind naming an unknown action",
      { rowKinds: { lost: { leading: ["nowhere"], trailing: [] } } },
      /unknown action "nowhere"/,
    ],
    [
      "a row kind naming one action twice",
      { rowKinds: { twice: { leading: ["pin"], trailing: ["pin"] } } },
      /names action pin twice/,
    ],
    [
      "an icon outside the set",
      { actions: { ...registry.actions, odd: action({ icon: "not-an-icon" }) } },
      /not in the icon set/,
    ],
    [
      "an unknown commit",
      { actions: { ...registry.actions, odd: action({ commit: "explode" }) } },
      /unknown commit "explode"/,
    ],
    [
      "an unknown reversal",
      { actions: { ...registry.actions, odd: action({ reversal: "maybe" }) } },
      /unknown reversal "maybe"/,
    ],
    [
      "an action without an icon",
      { actions: { ...registry.actions, odd: action({ icon: undefined }) } },
      /action odd has no icon/,
    ],
    [
      "an unknown action tone",
      { actions: { ...registry.actions, odd: action({ tone: "purple" }) } },
      /action odd has unknown tone "purple"/,
    ],
    [
      "an action without a label",
      { actions: { ...registry.actions, odd: action({ label: undefined }) } },
      /action odd has no label/,
    ],
    [
      "an action whose inverse label is not a label",
      { actions: { ...registry.actions, odd: action({ inverseLabel: "Unpin" }) } },
      /action odd \(inverse\) has no label/,
    ],
    [
      "a state without a word",
      { states: { job: { a: { code: "A", tone: "neutral", activity: "none" } } } },
      /state job.a has no word/,
    ],
    [
      "an unknown state tone",
      {
        states: {
          job: { a: { word: { data: "A" }, code: "A", tone: "accent", activity: "none" } },
        },
      },
      /state job.a has unknown tone "accent"/,
    ],
    [
      "a speaker without a label",
      { speakers: { other: { align: "start" } } },
      /speaker other has no label/,
    ],
    [
      "an unknown activity",
      {
        states: {
          job: { a: { word: { data: "A" }, code: "A", tone: "neutral", activity: "blink" } },
        },
      },
      /unknown activity "blink"/,
    ],
    [
      "an unknown speaker align",
      { speakers: { other: { label: { data: "Other" }, align: "left" } } },
      /unknown align "left"/,
    ],
  ])("refuses %s", (_name, part, message) => {
    expect(withPart(part)).toThrow(InvariantError);
    expect(withPart(part)).toThrow(message);
  });

  it("accepts a confirm edge with reversal none, which only rubber-bands", () => {
    const confirmEdge = {
      ...table,
      rowKinds: { draft: { leading: [], trailing: ["discard"] } },
    } as const;
    expect(defineRegistry(confirmEdge)).toBe(confirmEdge);
  });

  it.each([
    ["allow", true],
    ["Allow", true],
    ["approveAll", true],
    ["always-allow", true],
    ["deny_once", true],
    ["archive", false],
    ["allowance", false],
    ["grant", false],
  ] as const)("reads the key %s as consent: %s", (key, consent) => {
    expect(isConsentKey(key)).toBe(consent);
  });
});

describe("row actions", () => {
  it("resolves a row kind's actions edge first", () => {
    const sides = rowActions(registry, "item");
    expect(sides.leading.map((a) => a.label)).toEqual([{ data: "Pin" }]);
    expect(sides.trailing.map((a) => a.commit)).toEqual(["remove", "more"]);
  });

  it.each([
    ["an undoable edge", "item", "trailing", true],
    ["a toggle edge", "item", "leading", true],
    ["a confirm edge", "draft", "trailing", false],
    ["an empty side", "draft", "leading", false],
  ] as const)("arms %s: %s.%s", (_name, kind, side, arms) => {
    expect(edgeArms(rowActions(registry, kind)[side])).toBe(arms);
  });

  it("never arms a side whose edge opens the menu", () => {
    expect(edgeArms([{ commit: "more" }])).toBe(false);
  });

  it("lists a row's menu without the actions that only open it", () => {
    expect(rowMenuActions(registry, "item")).toEqual(["pin", "archive"]);
    expect(rowMenuActions(registry, "draft")).toEqual(["discard"]);
  });

  it.each(["toString", "constructor", "hasOwnProperty", "__proto__"])(
    "refuses the inherited key %s as a row kind",
    (kind) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a kind from data, as an untyped caller passes it
      const k = kind as "item";
      expect(() => rowActions(registry, k)).toThrow(/unknown row kind/);
      expect(() => rowMenuActions(registry, k)).toThrow(/unknown row kind/);
    },
  );
});

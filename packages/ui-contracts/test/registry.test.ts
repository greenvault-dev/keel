import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import {
  actionFace,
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

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input from an untyped caller
const consentOfNull = (): unknown => isConsentKey(null as unknown as string);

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
      "consent under a noun key",
      {
        actions: { ...registry.actions, approvals: action({ consent: true }) },
        rowKinds: { ask: { leading: [], trailing: ["approvals"] } },
      },
      /consent action approvals; consent is never a swipe/,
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
      /action odd has inverse label "Unpin", a bare string; it takes a copy Label/,
    ],
    [
      "an action whose label is a bare string",
      { actions: { ...registry.actions, odd: action({ label: "Pin" }) } },
      /action odd has label "Pin", a bare string/,
    ],
    [
      "an action whose label is an empty DataLabel",
      { actions: { ...registry.actions, odd: action({ label: { data: " " } }) } },
      /action odd has an empty label/,
    ],
    [
      "an action whose label is only an ellipsis",
      { actions: { ...registry.actions, odd: action({ label: { data: "..." } }) } },
      /action odd has label "\.\.\.", which has no words in it/,
    ],
    [
      "a state whose word is only a dash",
      {
        states: {
          job: { a: { word: { data: "—" }, code: "A", tone: "neutral", activity: "none" } },
        },
      },
      /state job.a has word "—", which has no words in it/,
    ],
    [
      "a speaker whose label is only marks",
      { speakers: { bot: { label: { data: "!!" }, align: "start" } } },
      /speaker bot has label "!!", which has no words in it/,
    ],
    [
      "an action whose label is a message with an empty ns and key",
      { actions: { ...registry.actions, odd: action({ label: { ns: "", key: "" } }) } },
      /action odd has a label with an empty ns or key/,
    ],
    [
      "a speaker whose label is a message with a blank key",
      { speakers: { bot: { label: { ns: "mail", key: "  " }, align: "start" } } },
      /speaker bot has a label with an empty ns or key/,
    ],
    [
      "an action whose label is both a message and data",
      {
        actions: {
          ...registry.actions,
          odd: action({ label: { ns: "mail", key: "a", data: "x" } }),
        },
      },
      /action odd has a label that is both shapes/,
    ],
    [
      "an action whose label is some other object",
      { actions: { ...registry.actions, odd: action({ label: { text: "Pin" } }) } },
      /action odd has a label that is not a copy Label/,
    ],
    [
      "a toggle without an inverse label",
      { actions: { ...registry.actions, star: action({ commit: "toggle", reversal: "inverse" }) } },
      /action star commits toggle without an inverseLabel/,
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

  it.each([
    "allow.once",
    "allow:once",
    "allow2",
    "allowonce",
    "approve/all",
    "ALWAYSALLOW",
    "deny!",
  ])("refuses the consent key %s on a row kind", (key) => {
    const call = withPart({
      actions: { ...registry.actions, [key]: action({ commit: "remove", reversal: "undo" }) },
      rowKinds: { req: { leading: [key], trailing: [] } },
    });
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(/consent is never a swipe/);
  });

  it("accepts a label of any script or of digits alone", () => {
    const labels = { data: "Ändern" };
    const call = withPart({
      actions: { ...registry.actions, odd: action({ label: labels, inverseLabel: { data: "2" } }) },
    });
    expect(call).not.toThrow();
  });

  it("returns the registry frozen, so it cannot be changed past its rules", () => {
    const fresh = {
      ...table,
      actions: { ...table.actions },
      rowKinds: { item: { leading: ["pin"], trailing: ["archive"] } },
    } as const;
    const r = defineRegistry(fresh);
    const trailing: unknown = Reflect.get(r.rowKinds.item, "trailing");
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.rowKinds.item.trailing)).toBe(true);
    expect(Object.isFrozen(r.actions.pin.label)).toBe(true);
    expect(() => Reflect.apply(Array.prototype.push, trailing, ["pin", "pin"])).toThrow(TypeError);
    expect(rowActions(r, "item").trailing.map((a) => a.key)).toEqual(["archive"]);
  });

  it("refuses a key that is not a string in isConsentKey", () => {
    expect(consentOfNull).toThrow(InvariantError);
    expect(consentOfNull).toThrow(/isConsentKey: key null is not a string/);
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
    ["allow.once", true],
    ["perm.allow", true],
    ["allow:once", true],
    ["allow2", true],
    ["allowonce", true],
    ["approve/all", true],
    ["ALWAYSALLOW", true],
    ["deny!", true],
    ["ALLOW_ONCE", true],
    ["approved", true],
    ["rejected", true],
    ["Allowed", true],
    ["denied", true],
    ["allowingAll", true],
    ["disallow", true],
    ["unapprove", true],
    ["reapprove", true],
    ["preapprove", true],
    ["autoApprove", true],
    ["autoapprove", true],
    ["always", true],
    ["alwaysOnce", true],
    ["allowCamera", true],
    ["allowList", false],
    ["allow-list", false],
    ["denyList", false],
    ["allowlist", false],
    ["alwaysOnTop", false],
    ["alwaysOn", false],
    ["approval", false],
    ["approvals", false],
    ["denial", false],
    ["display", false],
    ["undo", false],
    ["archive", false],
    ["allowance", false],
    ["approval2", false],
    ["grant", false],
  ] as const)("reads the key %s as consent: %s", (key, consent) => {
    expect(isConsentKey(key)).toBe(consent);
  });
});

describe("actionFace", () => {
  it("shows a toggle that is on by its inverse label and icon", () => {
    expect(actionFace(registry.actions.pin, false)).toEqual({
      label: { data: "Pin" },
      icon: "pin",
    });
    expect(actionFace(registry.actions.pin, true)).toEqual({
      label: { data: "Unpin" },
      icon: "unpin",
    });
  });

  it("keeps the icon of a toggle without an inverse icon, and ignores on for other commits", () => {
    const { inverseIcon: _drop, ...star } = registry.actions.pin;
    expect(actionFace(star, true).icon).toBe("pin");
    expect(actionFace(registry.actions.archive, true)).toEqual({
      label: { data: "Archive" },
      icon: "archive",
    });
  });
});

describe("row actions", () => {
  it("resolves a row kind's actions edge first", () => {
    const sides = rowActions(registry, "item");
    expect(sides.leading.map((a) => a.label)).toEqual([{ data: "Pin" }]);
    expect(sides.trailing.map((a) => a.commit)).toEqual(["remove", "more"]);
  });

  it("gives each resolved action its key, for onAction", () => {
    const sides = rowActions(registry, "item");
    expect([...sides.leading, ...sides.trailing].map((a) => a.key)).toEqual([
      ...registry.rowKinds.item.leading,
      ...registry.rowKinds.item.trailing,
    ]);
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

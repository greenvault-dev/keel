import { PRESS_KINDS } from "@keel-kit/motion";
import { SHEET_DETENTS } from "@keel-kit/motion/layout";
import { InvariantError } from "@keel-kit/result/invariant";
import { TEXT_ROLES } from "@keel-kit/tokens";
import { describe, expect, it } from "vitest";
import {
  ARIA_ROLES,
  CAPABILITIES,
  CONTENT_IDS,
  CONTRACTS,
  type ContractData,
  eventProp,
  FORMS,
  HIT_MIN,
  POINTER_KINDS,
  PRIMITIVE_IDS,
  REGISTRY_AXES,
  TIERS,
} from "../src/index.ts";

const rows: readonly [string, ContractData][] = PRIMITIVE_IDS.map((id) => [id, CONTRACTS[id]]);

describe("ids", () => {
  it("lists each primitive and content id once, in kebab case", () => {
    for (const ids of [PRIMITIVE_IDS, CONTENT_IDS]) {
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
    expect(PRIMITIVE_IDS.some((id) => (CONTENT_IDS as readonly string[]).includes(id))).toBe(false);
  });

  it("keeps the form and pointer axes and the hit minimums", () => {
    expect(FORMS).toEqual(["phone", "desktop"]);
    expect(POINTER_KINDS).toEqual(["coarse", "fine"]);
    expect(HIT_MIN).toEqual({ coarse: 44, fine: 24 });
  });
});

describe("CONTRACTS", () => {
  it("has a row for every primitive and no other", () => {
    expect(Object.keys(CONTRACTS)).toEqual([...PRIMITIVE_IDS]);
  });

  it.each(rows)("%s: closed lists without duplicates", (_id, c) => {
    for (const list of [c.roles, c.variants, c.sizes, c.states, c.events, c.capabilities]) {
      expect(new Set(list).size).toBe(list.length);
    }
    for (const role of c.roles) expect(ARIA_ROLES).toContain(role);
    for (const capability of c.capabilities) expect(CAPABILITIES).toContain(capability);
    expect(TIERS).toContain(c.tier);
    expect(c.states.length).toBeGreaterThan(0);
    expect(c.summary).toMatch(/^[A-Z].*\.$/);
  });

  it.each(rows)("%s: the variant axis is named exactly when it has values", (_id, c) => {
    if (c.registry === null) {
      expect(c.axis === null).toBe(c.variants.length === 0);
    } else {
      expect(REGISTRY_AXES).toContain(c.registry);
      expect(c.axis).not.toBeNull();
      expect(c.variants).toEqual([]);
    }
  });

  it.each(rows)("%s: takes the highlight state exactly when it is an anchor", (_id, c) => {
    expect(c.states.includes("highlight")).toBe(c.capabilities.includes("anchor"));
  });

  it("takes the values other packages own from them", () => {
    expect(CONTRACTS.press.variants).toBe(PRESS_KINDS);
    expect(CONTRACTS.text.variants).toBe(TEXT_ROLES);
    expect(CONTRACTS.sheet.sizes).toEqual(["fit", ...SHEET_DETENTS]);
  });

  it("draws the registry-driven axes from the registry", () => {
    expect(CONTRACTS.row.registry).toBe("rowKinds");
    expect(CONTRACTS["status-mark"].registry).toBe("states");
    expect(CONTRACTS.message.registry).toBe("speakers");
  });
});

describe("eventProp", () => {
  it.each([
    [
      "an event the primitive does not report",
      "row",
      "longpress",
      /row has no event "longpress"; its events are open, /,
    ],
    ["a callback name in place of an event", "row", "swipeOpen", /row has no event "swipeOpen"/],
    ["an unknown primitive", "rows", "open", /unknown primitive "rows"/],
    ["an inherited key", "row", "toString", /row has no event "toString"/],
  ])("refuses %s from an untyped caller", (_name, id, event, message) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- data from an untyped caller
    const call = (): unknown => eventProp(id as "row", event as "open");
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(message);
  });
});

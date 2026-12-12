import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  CONDITION_FORMS,
  type Condition,
  formatCondition,
  formatLocator,
  formatPoint,
  LOCATOR_FORMS,
  type Locator,
  locatorOptionsFor,
  parseCondition,
  parseLocator,
  parsePoint,
  urlMatches,
} from "../src/index.ts";
import { grammarTable } from "../src/testing.ts";

describe("locator round trip", () => {
  for (const row of grammarTable.locators) {
    it(row.text, () => {
      const parsed = parseLocator(row.text);
      expect(parsed).toEqual({ ok: true, value: row.value });
      expect(formatLocator(row.value)).toBe(row.canonical ?? row.text);
      expect(parseLocator(formatLocator(row.value))).toEqual({ ok: true, value: row.value });
    });
  }
});

describe("condition round trip", () => {
  for (const row of grammarTable.conditions) {
    it(row.text, () => {
      expect(parseCondition(row.text)).toEqual({ ok: true, value: row.value });
      expect(formatCondition(row.value)).toBe(row.canonical ?? row.text);
    });
  }
});

describe("refused locators name the valid forms", () => {
  for (const text of grammarTable.refusedLocators) {
    it(JSON.stringify(text), () => {
      const r = parseLocator(text);
      expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
      if (!r.ok) expect(r.error.hint).toContain(LOCATOR_FORMS[0]);
    });
  }
});

describe("refused conditions name the valid forms", () => {
  for (const text of grammarTable.refusedConditions) {
    it(JSON.stringify(text), () => {
      const r = parseCondition(text);
      expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
      if (!r.ok && !text.startsWith("visible=")) expect(r.error.hint).toContain(CONDITION_FORMS[0]);
    });
  }
});

describe("bare points", () => {
  it("are refused where both units exist", () => {
    const r = parseLocator("10,20", locatorOptionsFor("ios-sim"));
    expect(r.ok ? "ok" : r.error.hint).toMatch(/css:X,Y.*pt:X,Y/);
  });

  it("take the one unit where only one exists", () => {
    expect(parseLocator("10,20", locatorOptionsFor("ios-device"))).toEqual({
      ok: true,
      value: { by: "point", at: { unit: "pt", x: 10, y: 20 } },
    });
    expect(parsePoint("3,4", locatorOptionsFor("web"))).toEqual({
      ok: true,
      value: { unit: "css", x: 3, y: 4 },
    });
  });

  it("inside a condition follow the same options", () => {
    const r = parseCondition("visible=10,20", { requireUnit: true });
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
  });

  it("a css: point that holds a selector points at css=", () => {
    const r = parseLocator("css:.btn");
    expect(r.ok ? "" : r.error.message).toContain("css=SELECTOR");
  });
});

describe("points round trip", () => {
  const numbers = [0, -0, 1, -1.5, 0.1 + 0.2, 1e21, -1e-7, 5e-324, Number.MAX_VALUE, 123_456.789];
  for (const n of numbers) {
    it(`${formatPoint({ unit: "pt", x: n, y: n })} reads back`, () => {
      const p = { unit: "pt", x: n, y: -n } as const;
      expect(parsePoint(formatPoint(p))).toEqual({ ok: true, value: p });
    });
  }

  // Every malformed number gets the numbers message: .5 and +1 are refused (no digit before the point,
  // a + sign), as are spaces and a trailing point.
  for (const text of [
    "css:1,2,3",
    "css:.5,2",
    "css:+1,2",
    "css: 1,2",
    "css:1.,2",
    "css:1,.5",
    "pt:+1,2",
  ]) {
    it(`${text} asks for numbers, not a selector`, () => {
      const r = parseLocator(text);
      expect(r.ok ? "" : r.error.message).toContain("two finite numbers");
      expect(r.ok ? "" : r.error.message).not.toContain("css=SELECTOR");
    });
  }
});

function throwsInvariant(fn: () => unknown): void {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(isInvariantError(thrown)).toBe(true);
}

describe("values with no written form", () => {
  const locators: Locator[] = [
    { by: "role", role: "a:b" },
    { by: "role", role: "1st" },
    { by: "role", role: "button", name: "" },
    { by: "css", selector: "" },
    { by: "text", text: "", exact: true },
    { by: "label", label: "" },
    { by: "id", id: "" },
    { by: "point", at: { unit: "css", x: Number.NaN, y: 1 } },
  ];
  for (const l of locators) {
    it(`formatLocator refuses ${JSON.stringify(l)}`, () => {
      expect(() => formatLocator(l)).toThrow(/has no written form/);
      throwsInvariant(() => formatLocator(l));
    });
  }

  const conditions: Condition[] = [
    { kind: "visible", at: { by: "role", role: "a:b" } },
    { kind: "text", text: "" },
    { kind: "url", pattern: "" },
    { kind: "js", expr: "" },
    { kind: "frontmost", app: "" },
    { kind: "quiet", quietMs: 0 },
    { kind: "quiet", quietMs: 1.5 },
  ];
  for (const c of conditions) {
    it(`formatCondition refuses ${JSON.stringify(c)}`, () => {
      throwsInvariant(() => formatCondition(c));
    });
  }

  it("formatPoint refuses a coordinate that is not finite", () => {
    throwsInvariant(() => formatPoint({ unit: "pt", x: 1, y: Number.POSITIVE_INFINITY }));
  });

  it("a role name holding a colon still has a written form", () => {
    const l: Locator = { by: "role", role: "link", name: "a:b" };
    expect(parseLocator(formatLocator(l))).toEqual({ ok: true, value: l });
  });
});

describe("urlMatches", () => {
  const table: [string, string, boolean][] = [
    ["https://a.example/done", "/done", true],
    ["https://a.example/done", "/dove", false],
    ["https://a.example/x/done", "*/done", true],
    ["https://a.example/done/more", "*/done", false],
    ["https://a.example/a.b", "https://a.example/a.b", true],
    ["https://a.example/aXb", "https://a.example/a.b*", false],
    ["https://a.example/p?q=1", "*?q=*", true],
  ];
  for (const [url, pattern, expected] of table) {
    it(`${pattern} on ${url}`, () => expect(urlMatches(url, pattern)).toBe(expected));
  }
});

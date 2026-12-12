import { describe, expect, it } from "vitest";
import {
  CONDITION_FORMS,
  formatCondition,
  formatLocator,
  LOCATOR_FORMS,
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

import { describe, expect, it } from "vitest";
import { jsonEqual } from "../src/index.ts";

describe("jsonEqual", () => {
  it.each([
    ["equal scalars", 1, 1, true],
    ["different scalars", 1, 2, false],
    ["a string and a number", "1", 1, false],
    ["null and an object", null, {}, false],
    ["objects in another key order", { a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }, true],
    ["arrays in another order", [1, 2], [2, 1], false],
    ["arrays of another length", [1], [1, 1], false],
    ["an array and an object", [], {}, false],
    ["an undefined value and a missing key", { a: 1, b: undefined }, { a: 1 }, true],
    ["a missing key and one more key", { a: 1 }, { a: 1, b: 2 }, false],
    ["the same keys with another nested value", { a: { b: 1 } }, { a: { b: 2 } }, false],
    ["a key only on one side, counts equal", { a: 1, b: undefined }, { a: 1, c: undefined }, true],
  ])("%s", (_name, a, b, equal) => {
    expect(jsonEqual(a, b)).toBe(equal);
    expect(jsonEqual(b, a)).toBe(equal);
  });
});

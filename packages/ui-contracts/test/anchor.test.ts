import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { anchorRef, parseEntityColor } from "../src/index.ts";

describe("anchorRef", () => {
  it("makes a frozen reference that keeps its id", () => {
    const a = anchorRef("row-1");
    expect(a.id).toBe("row-1");
    expect(Object.isFrozen(a)).toBe(true);
  });

  it("refuses an empty id", () => {
    expect(() => anchorRef("")).toThrow(InvariantError);
  });
});

describe("parseEntityColor", () => {
  it.each([
    ["#A1B2C3", { hex: "#a1b2c3" }],
    [0, { series: 0 }],
    [7, { series: 7 }],
    ["red", null],
    ["#abc", null],
    [-1, null],
    [1.5, null],
    [Number.NaN, null],
    [null, null],
    [{ hex: "#AABBCC" }, { hex: "#aabbcc" }],
    [{ series: 2 }, { series: 2 }],
    [{ hex: "red" }, null],
    [{ hex: 3 }, null],
    [{ series: -1 }, null],
    [{ series: "2" }, null],
    [{ hex: "#aabbcc", series: 2 }, null],
    [{}, null],
    [["#aabbcc"], null],
  ])("reads %j as %j", (value, expected) => {
    expect(parseEntityColor(value)).toEqual(expected);
  });

  it.each([{ hex: "#2f6fde" }, { series: 0 }, { series: 11 }] as const)(
    "reads %j back after a JSON round trip",
    (color) => {
      expect(parseEntityColor(JSON.parse(JSON.stringify(color)))).toEqual(color);
    },
  );
});

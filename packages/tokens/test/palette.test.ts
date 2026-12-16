import { expect, it } from "vitest";
import {
  chartDistance,
  chartLines,
  contrastRatio,
  parseHex,
  parsePaletteSeed,
} from "../src/index.ts";

it("normalizes colour input without relaxing persisted hex", () => {
  for (const raw of ["#AbC", " abc ", "AaBBcC", "#aabbcc"])
    expect(parsePaletteSeed(raw)).toBe("#aabbcc");
  for (const raw of ["#ff", "1234", "##abc", "#abcdeg", "112233ff"])
    expect(parsePaletteSeed(raw)).toBeNull();
  expect(parseHex("#abc")).toBeNull();
});

it("keeps spaced lines distinct after adjusting for a custom raised surface", () => {
  const ground = "#949494";
  const lines = chartLines("spaced", 0, "dark", ground);
  expect(chartDistance(lines)).toBeGreaterThanOrEqual(8);
  for (const line of lines) expect(contrastRatio(line, ground)).toBeGreaterThanOrEqual(3);
});

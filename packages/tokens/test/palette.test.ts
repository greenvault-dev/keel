import { expect, it } from "vitest";
import { parseHex, parsePaletteSeed } from "../src/index.ts";

it("normalizes colour input without relaxing persisted hex", () => {
  for (const raw of ["#AbC", " abc ", "AaBBcC", "#aabbcc"])
    expect(parsePaletteSeed(raw)).toBe("#aabbcc");
  for (const raw of ["#ff", "1234", "##abc", "#abcdeg", "112233ff"])
    expect(parsePaletteSeed(raw)).toBeNull();
  expect(parseHex("#abc")).toBeNull();
});

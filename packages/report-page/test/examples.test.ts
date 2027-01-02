import { expect, test } from "vitest";
import { VERSIONS, WEEKS } from "../examples/calls.ts";
import { COMPARISONS, FULFILLED, POINTS, SERIOUS, trial } from "../examples/counts.ts";
import { EXAMPLES, exampleFile } from "../examples/index.ts";

const text = (html: string): string => html.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]*>/g, " ");

test.each(Object.entries(EXAMPLES))("%s is one file without holes", (_, report) => {
  const words = text(exampleFile(report));
  expect(words).not.toMatch(/undefined|NaN|Infinity|\[object/);
  expect(words).toContain("invented example");
});

const clear = (version: number) =>
  [...POINTS, FULFILLED, SERIOUS]
    .filter((p) => trial(p)[version]?.comparison?.distinguishable)
    .map((p) => p.label);

// The sentences are written by hand. These are the facts they rest on.
test("the verdicts say what the numbers say", () => {
  const [hours, search, goodbye] = POINTS.map((p) => p.label);
  expect(clear(1)).toEqual([hours, search, goodbye]);
  expect(clear(2)).toEqual([search, goodbye]);
  expect(COMPARISONS).toBe(14);
  const serious = trial(SERIOUS)[1]?.rate;
  expect(serious && serious.k / serious.n).toBeCloseTo(0.3, 1);
  const quiet = POINTS[1]?.of(WEEKS.slice(-4).flat());
  expect(quiet && quiet.k / quiet.n).toBeCloseTo(0.5, 1);
  expect(VERSIONS.map((v) => v.name)).toEqual(["Today", "New", "Short"]);
});

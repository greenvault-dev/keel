// The closed sets of the vocabulary are frozen: an importer cannot change a set every theme shares.
import { describe, expect, it } from "vitest";
import * as vocabulary from "../src/vocabulary.ts";

describe("the vocabulary's closed sets", () => {
  const sets = Object.entries(vocabulary).filter(([, v]) => Array.isArray(v));

  it("finds the sets", () => {
    expect(sets.map(([name]) => name)).toEqual(
      expect.arrayContaining(["MODES", "COLOR_ROLES", "SHAPE_ROLES", "TEXT_ROLES", "MATERIALS"]),
    );
  });

  it.each(sets)("freezes %s", (_name, set) => {
    expect(Object.isFrozen(set)).toBe(true);
    expect(() => Reflect.apply(Array.prototype.push, set, ["extra"])).toThrow(TypeError);
  });
});

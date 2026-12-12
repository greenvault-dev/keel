import { describe, expect, it } from "vitest";
import { errorCode } from "../src/index.ts";

describe("errorCode", () => {
  it("reads a string code from an error or a plain object", () => {
    const enoent = Object.assign(new Error("missing"), { code: "ENOENT" });
    expect(errorCode(enoent)).toBe("ENOENT");
    expect(errorCode({ code: "23505" })).toBe("23505");
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "ENOENT"],
    ["an error without a code", new Error("x")],
    ["a numeric code", { code: -2 }],
  ])("gives undefined for %s", (_name, thrown: unknown) => {
    expect(errorCode(thrown)).toBeUndefined();
  });

  it("never throws, even when reading code does", () => {
    const hostile = {
      get code(): string {
        throw new Error("boom");
      },
    };
    expect(errorCode(hostile)).toBeUndefined();
  });
});

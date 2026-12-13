import { describe, expect, it } from "vitest";
import { isPlainName, isSafeRelativePath } from "../src/index.ts";

describe("isPlainName", () => {
  it.each([
    ["session-1", true],
    ["A.b_c-9", true],
    ["a..b", true],
    ["x".repeat(64), true],
    ["x".repeat(65), false],
    ["", false],
    [".hidden", false],
    ["-flag", false],
    ["_lead", false],
    ["a/b", false],
    ["../x", false],
    ["a b", false],
  ])("%j is plain: %s", (name, plain) => {
    expect(isPlainName(name)).toBe(plain);
  });

  it("takes its own length limit", () => {
    expect(isPlainName("x".repeat(100), { maxLength: 100 })).toBe(true);
    expect(isPlainName("x".repeat(101), { maxLength: 100 })).toBe(false);
    expect(() => isPlainName("x", { maxLength: 0 })).toThrow();
  });
});

describe("isSafeRelativePath", () => {
  it.each([
    ["bin/tool", true],
    ["a", true],
    ["a..b/c", true],
    ["", false],
    ["/abs", false],
    ["C:/x", false],
    ["c:x", false],
    ["a\\b", false],
    ["a\0b", false],
    ["../x", false],
    ["a/../b", false],
    ["a/./b", false],
    ["./a", false],
    ["a//b", false],
    ["a/", false],
    ["..", false],
  ])("%j is safe: %s", (path, safe) => {
    expect(isSafeRelativePath(path)).toBe(safe);
  });
});

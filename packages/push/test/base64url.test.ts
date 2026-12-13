import { describe, expect, it } from "vitest";
import { decodeBase64url } from "../src/base64url.ts";

describe("decodeBase64url", () => {
  it.each([
    ["AQID", [1, 2, 3]],
    ["AQI", [1, 2]],
    ["AQI=", [1, 2]],
    ["AQ==", [1]],
    ["", []],
  ])("decodes %j", (text, bytes) => {
    expect([...(decodeBase64url(text) ?? [-1])]).toEqual(bytes);
  });

  it.each([["A"], ["AQ="], ["AR"], ["A+/B"], ["AQ=A"], [`${"=".repeat(100_000)}x`]])(
    "refuses %j",
    (text) => {
      expect(decodeBase64url(text)).toBeUndefined();
    },
  );
});

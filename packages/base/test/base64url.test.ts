import { describe, expect, it } from "vitest";
import { decodeBase64url, encodeBase64url } from "../src/index.ts";

describe("decodeBase64url", () => {
  it.each([
    ["AQID", [1, 2, 3]],
    ["AQI", [1, 2]],
    ["AQI=", [1, 2]],
    ["AQ==", [1]],
    ["", []],
    ["-_8", [251, 255]],
  ])("decodes %j", (text, bytes) => {
    expect([...(decodeBase64url(text) ?? [-1])]).toEqual(bytes);
  });

  it.each([["A"], ["AQ="], ["AR"], ["A+/B"], ["AQ=A"], [`${"=".repeat(100_000)}x`]])(
    "refuses %j",
    (text) => {
      expect(decodeBase64url(text)).toBeUndefined();
    },
  );

  it("reads back what encodeBase64url writes, for every length up to 9 bytes", () => {
    for (let n = 0; n <= 9; n += 1) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 251) & 0xff);
      const text = encodeBase64url(bytes);
      expect(text).not.toMatch(/[=+/]/);
      expect([...(decodeBase64url(text) ?? [])]).toEqual([...bytes]);
    }
  });
});

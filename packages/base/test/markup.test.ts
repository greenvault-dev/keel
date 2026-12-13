import { describe, expect, it } from "vitest";
import { escapeAttribute } from "../src/index.ts";

describe("escapeAttribute", () => {
  it("escapes the five markup characters and leaves the rest", () => {
    expect(escapeAttribute(`a&b"c'd<e>f`)).toBe("a&amp;b&quot;c&#39;d&lt;e&gt;f");
    expect(escapeAttribute("plain text 1.2.3")).toBe("plain text 1.2.3");
    expect(escapeAttribute("&amp;")).toBe("&amp;amp;");
  });
});

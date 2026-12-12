import { describe, expect, it } from "vitest";
import { localeChoiceSchema, negotiateLocale } from "../src/index.ts";

const supported = ["en", "de", "pt-BR"] as const;

describe("negotiateLocale", () => {
  const cases: readonly [string, readonly string[], string][] = [
    ["an exact match", ["de"], "de"],
    ["an exact match ignoring case", ["PT-br"], "pt-BR"],
    ["a region falls to its language", ["de-CH"], "de"],
    ["a script and region fall to the language", ["de-Latn-AT"], "de"],
    ["a language finds a regional tag", ["pt"], "pt-BR"],
    ["the person's order wins over the supported order", ["fr", "de", "en"], "de"],
    ["an unsupported language goes to the default", ["fr", "it"], "en"],
    ["an invalid tag is skipped", ["not a tag", "de"], "de"],
    ["nothing requested goes to the default", [], "en"],
  ];
  for (const [name, requested, want] of cases)
    it(name, () => {
      expect(negotiateLocale(requested, supported, "en")).toBe(want);
    });

  it("returns the default even when nothing is supported", () => {
    expect(negotiateLocale(["de"], [], "en")).toBe("en");
  });
});

describe("localeChoiceSchema", () => {
  it("accepts a canonical tag and system", () => {
    expect(localeChoiceSchema.safeParse({ locale: "en-GB" }).success).toBe(true);
    expect(localeChoiceSchema.safeParse({ locale: "system" }).success).toBe(true);
  });

  it("rejects a non-canonical tag, a non-tag and a missing field", () => {
    expect(localeChoiceSchema.safeParse({ locale: "en-gb" }).success).toBe(false);
    expect(localeChoiceSchema.safeParse({ locale: "not a tag" }).success).toBe(false);
    expect(localeChoiceSchema.safeParse({}).success).toBe(false);
  });
});

// Each case of the catalog contract, run on a namespace that breaks its rule: the case must report it.
import type { CaseContext } from "@keel-kit/contract-kit";
import { describe, expect, it } from "vitest";
import type { CopyNamespace } from "../src/index.ts";
import { type CatalogSubject, catalogContract } from "../src/testing.ts";

/** Runs one case by name and returns what it compared against an empty list. */
async function problems(name: string, subject: CatalogSubject): Promise<unknown[]> {
  const found = catalogContract.cases.find((c) => c.name.startsWith(name));
  if (found === undefined) throw new Error(`no case ${name}`);
  const seen: unknown[] = [];
  const ctx: CaseContext = {
    signal: new AbortController().signal,
    onCleanup: () => {},
    equal: (actual) => {
      if (Array.isArray(actual)) seen.push(...actual);
    },
  };
  await found.run(subject, ctx);
  return seen;
}

/** A namespace read from a JSON file: the type check never saw it. */
function fromJson(v: unknown): CopyNamespace {
  return JSON.parse(JSON.stringify(v));
}

const base: CopyNamespace = {
  id: "fixture",
  baseLocale: "en",
  messages: {
    greeting: "Hello, {name}",
    count: { plural: "n", forms: { one: "{n} item", other: "{n} items" } },
    kind: { select: "kind", cases: { a: "A", b: "B" } },
    terms: { rich: "See <link>terms</link>." },
  },
  translations: {},
};

const goodDe = {
  greeting: "Hallo, {name}",
  count: { plural: "n", forms: { one: "{n} Ding", other: "{n} Dinge" } },
  kind: { select: "kind", cases: { a: "A", b: "B" } },
  terms: { rich: "Siehe <link>Bedingungen</link>." },
};

/** The fixture with a de pack: the good one with `de` laid over it. */
function subjectWithDe(de: Readonly<Record<string, unknown>>): CatalogSubject {
  return {
    namespaces: [base],
    packs: [{ ns: "fixture", locale: "de", messages: { ...goodDe, ...de } }],
  };
}

/** The fixture with `messages` as its built-in de translation, as if read from a file. */
function subjectWithBuiltInDe(messages: Readonly<Record<string, unknown>>): CatalogSubject {
  return { namespaces: [fromJson({ ...base, translations: { de: messages } })] };
}

describe("catalog contract cases", () => {
  it("the fixture passes every case", async () => {
    for (const c of catalogContract.cases)
      expect(await problems(c.name, subjectWithDe({}))).toEqual([]);
  });

  it("reports a pack of an unregistered namespace", async () => {
    const subject = { namespaces: [base], packs: [{ ns: "other", locale: "de", messages: {} }] };
    expect(await problems("every pack names", subject)).toHaveLength(1);
  });

  describe("a built-in locale that does not have exactly the catalog's keys", () => {
    it("passes the good translation", async () => {
      expect(await problems("every built-in locale", subjectWithBuiltInDe(goodDe))).toEqual([]);
    });

    it("reports a missing key, and the runtime does not serve the locale", async () => {
      const { greeting: _, ...missing } = goodDe;
      expect(await problems("every built-in locale", subjectWithBuiltInDe(missing))).toEqual([
        "fixture de greeting: missing",
      ]);
      expect(await problems("every locale resolves", subjectWithBuiltInDe(missing))).toHaveLength(
        1,
      );
    });

    it("reports an extra key", async () => {
      expect(
        await problems("every built-in locale", subjectWithBuiltInDe({ ...goodDe, extra: "E" })),
      ).toEqual(["fixture de extra: a key the base locale lacks"]);
    });

    it("reports a plural without an other form", async () => {
      const count = { plural: "n", forms: { one: "{n} Ding" } };
      expect(
        await problems("every built-in locale", subjectWithBuiltInDe({ ...goodDe, count })),
      ).toEqual(["fixture de count: not the base locale's kind, variable or cases"]);
    });

    it("reports a base message of no known shape", async () => {
      const odd = fromJson({ ...base, messages: { ...base.messages, odd: { text: "?" } } });
      expect(await problems("every built-in locale", { namespaces: [odd] })).toEqual([
        "fixture en odd: not a message",
      ]);
    });
  });

  it("reports a renamed placeholder", async () => {
    expect(
      await problems("placeholders match", subjectWithDe({ greeting: "Hallo, {nme}" })),
    ).toEqual(["fixture de (pack) greeting: placeholders {nme}, base has {name}"]);
  });

  it("reports a brace outside a placeholder", async () => {
    const found = await problems(
      "placeholders match",
      subjectWithDe({ greeting: "Hallo {name} }" }),
    );
    expect(found).toEqual(["fixture de (pack) greeting: a brace outside a {placeholder}"]);
  });

  it("reports a renamed and an unclosed rich tag", async () => {
    expect(
      await problems("rich tags match", subjectWithDe({ terms: { rich: "Siehe <lnk>B</lnk>." } })),
    ).toHaveLength(1);
    expect(
      await problems("rich tags match", subjectWithDe({ terms: { rich: "Siehe <link>B." } })),
    ).toHaveLength(2);
  });

  it("reports plural forms that are not the locale's categories", async () => {
    const found = await problems(
      "plural forms",
      subjectWithDe({ count: { plural: "n", forms: { few: "{n} D", other: "{n} Dinge" } } }),
    );
    expect(found).toEqual(["fixture de (pack) count: forms few,other, the locale has one,other"]);
  });

  it("reports select cases that differ from the base", async () => {
    const ns: CopyNamespace = {
      ...base,
      translations: { de: { ...base.messages, kind: { select: "kind", cases: { a: "A" } } } },
    };
    expect(await problems("select cases", { namespaces: [ns] })).toHaveLength(1);
  });

  it("reports missing content and content of another structure", async () => {
    const ns: CopyNamespace = {
      ...base,
      translations: { de: base.messages },
      content: { en: { title: "T", items: ["a"] }, de: { title: "T", items: [] } },
    };
    expect(await problems("content is complete", { namespaces: [ns] })).toEqual([
      "fixture de: content.items differs from the base locale",
    ]);
    const missing: CopyNamespace = { ...ns, content: { en: { title: "T", items: ["a"] } } };
    expect(await problems("content is complete", { namespaces: [missing] })).toEqual([
      "fixture de: no content",
    ]);
  });

  it("reports empty and padded strings", async () => {
    expect(await problems("no string", subjectWithDe({ greeting: " Hallo, {name}" }))).toHaveLength(
      1,
    );
    const ns: CopyNamespace = { ...base, content: { en: { title: "" } } };
    expect(await problems("no string", { namespaces: [ns] })).toEqual([
      "fixture en: content.title is empty or padded",
    ]);
  });

  it("reports a locale one namespace serves and another does not", async () => {
    const other: CopyNamespace = {
      id: "other",
      baseLocale: "en",
      messages: { a: "A" },
      translations: {},
    };
    expect(
      await problems("every namespace serves", { ...subjectWithDe({}), namespaces: [base, other] }),
    ).toEqual(["other: no de"]);
  });

  it("reports a locale the runtime cannot serve", async () => {
    const ns: CopyNamespace = {
      ...base,
      translations: { de: base.messages },
      content: { en: { t: "T" } },
    };
    expect(await problems("every locale resolves", { namespaces: [ns] })).toHaveLength(1);
  });
});

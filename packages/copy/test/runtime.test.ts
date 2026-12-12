import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  type CopyNamespace,
  type CopyRuntime,
  type CopyRuntimeOptions,
  createCopyRuntime,
  defineCopy,
  msg,
  supportedLocales,
  translate,
} from "../src/index.ts";
import { filesCopy, filesEs, statusCopy, statusEs } from "./support/namespaces.ts";

function runtime(o: CopyRuntimeOptions): CopyRuntime {
  const r = createCopyRuntime(o);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("rendering", () => {
  const en = runtime({ namespaces: [filesCopy], locale: "en" });
  const de = runtime({ namespaces: [filesCopy], locale: "de" });

  it("fills placeholders", () => {
    expect(en.text(msg(filesCopy, "greeting", { name: "Ada" }))).toBe("Hello, Ada");
  });

  it("picks the plural form by the locale's rules and groups the count", () => {
    expect(en.text(msg(filesCopy, "count", { count: 1 }))).toBe("1 file");
    expect(en.text(msg(filesCopy, "count", { count: 1200 }))).toBe("1,200 files");
    expect(de.text(msg(filesCopy, "count", { count: 1200 }))).toBe("1.200 Dateien");
  });

  it("picks the select case", () => {
    expect(de.text(msg(filesCopy, "kind", { kind: "folder", name: "docs" }))).toBe(
      "Ein Ordner namens docs",
    );
  });

  it("splits rich slots into segments and keeps their text in plain text", () => {
    const ref = msg(filesCopy, "terms", { action: "signing" });
    expect(en.segments(ref)).toEqual([
      { text: "Read the " },
      { tag: "link", text: "terms" },
      { text: " before signing." },
    ]);
    expect(en.text(ref)).toBe("Read the terms before signing.");
  });

  it("never reads an argument as a rich slot", () => {
    const ref = msg(filesCopy, "terms", { action: "<link>x</link>" });
    expect(en.segments(ref)).toEqual([
      { text: "Read the " },
      { tag: "link", text: "terms" },
      { text: " before <link>x</link>." },
    ]);
  });

  it("shows data labels as they are", () => {
    expect(en.text({ data: "{name} <b>" })).toBe("{name} <b>");
    expect(en.segments({ data: "hi" })).toEqual([{ text: "hi" }]);
  });

  it("leaves a placeholder without an argument as written", () => {
    expect(en.text({ ns: "files", key: "greeting" })).toBe("Hello, {name}");
  });

  it("treats a reference to a key or namespace it does not hold as a bug", () => {
    expect(isInvariantError(thrown(() => en.text({ ns: "files", key: "nope" })))).toBe(true);
    expect(isInvariantError(thrown(() => en.text({ ns: "other", key: "title" })))).toBe(true);
    expect(isInvariantError(thrown(() => en.bind(statusCopy)))).toBe(true);
  });

  describe("names that Object.prototype also has", () => {
    const proto: CopyNamespace = {
      id: "proto",
      baseLocale: "en",
      messages: {
        kind: { select: "kind", cases: { a: "A", other: "Other" } },
        hi: "Hi {constructor}",
      },
      translations: {},
    };
    const r = runtime({ namespaces: [proto], locale: "en" });

    it("sends a select value without an own case to other", () => {
      expect(r.text({ ns: "proto", key: "kind", args: { kind: "toString" } })).toBe("Other");
    });

    it("leaves a placeholder without an own argument as written", () => {
      expect(r.text({ ns: "proto", key: "hi", args: {} })).toBe("Hi {constructor}");
    });

    it("treats a key the catalog does not own as a bug", () => {
      expect(isInvariantError(thrown(() => r.text({ ns: "proto", key: "toString" })))).toBe(true);
    });
  });

  it("binds a namespace to the locale", () => {
    const files = de.bind(filesCopy);
    expect(files.locale).toBe("de");
    expect(files.t("title")).toBe("Dateien");
    expect(files.rich("terms", { action: "Abschluss" })[1]).toEqual({
      tag: "link",
      text: "Bedingungen",
    });
  });
});

describe("packs", () => {
  it("serves a pack's messages and content for its locale", () => {
    const es = runtime({
      namespaces: [filesCopy, statusCopy],
      packs: [filesEs, statusEs],
      locale: "es",
    });
    expect(es.bind(filesCopy).t("count", { count: 1 })).toBe("1 archivo");
    expect(es.bind(statusCopy).content().footer.note).toBe("Hecho con cuidado");
  });

  it("replaces built-in messages of the same locale", () => {
    const de = translate(statusCopy, "de", { working: "Läuft", idle: "Bereit" });
    const r = runtime({ namespaces: [statusCopy], packs: [de], locale: "de" });
    expect(r.bind(statusCopy).t("working")).toBe("Läuft");
    expect(r.bind(statusCopy).content().nav[0]?.label).toBe("Start");
  });

  it("fails with missing_namespace for a pack of an unregistered namespace", () => {
    const r = createCopyRuntime({ namespaces: [statusCopy], packs: [filesEs], locale: "en" });
    expect(r.ok ? undefined : r.error.kind).toBe("missing_namespace");
  });

  it("fails with invalid_pack naming the keys of a pack that does not fit", () => {
    const pack = {
      ns: "files",
      locale: "fr",
      messages: { title: "Fichiers", count: "x", extra: "y" },
    };
    const r = createCopyRuntime({ namespaces: [filesCopy], packs: [pack], locale: "en" });
    expect(r.ok ? undefined : r.error).toMatchObject({
      kind: "invalid_pack",
      ns: "files",
      locale: "fr",
      keys: ["count", "extra", "greeting", "kind", "terms"],
    });
  });

  it("fails with invalid_pack for content of another structure", () => {
    const pack = translate(
      statusCopy,
      "fr",
      { working: "Travaille", idle: "Prêt" },
      { nav: [], footer: { note: "Fait" } },
    );
    const r = createCopyRuntime({ namespaces: [statusCopy], packs: [pack], locale: "en" });
    expect(r.ok ? undefined : r.error).toMatchObject({
      kind: "invalid_pack",
      keys: ["content.nav"],
    });
  });

  it("fails with invalid_pack for a locale tag that is not canonical", () => {
    const pack = { ...filesEs, locale: "es-es" };
    const r = createCopyRuntime({ namespaces: [filesCopy], packs: [pack], locale: "en" });
    expect(r.ok ? undefined : r.error.kind).toBe("invalid_pack");
  });

  it("treats two packs for one namespace and locale as a bug", () => {
    const e = thrown(() =>
      createCopyRuntime({ namespaces: [filesCopy], packs: [filesEs, filesEs], locale: "en" }),
    );
    expect(isInvariantError(e)).toBe(true);
  });
});

describe("locales", () => {
  it("fails with missing_locale when a namespace does not serve the locale", () => {
    const r = createCopyRuntime({
      namespaces: [filesCopy, statusCopy],
      packs: [filesEs],
      locale: "es",
    });
    expect(r.ok ? undefined : r.error.kind).toBe("missing_locale");
  });

  it("names the canonical tag when the locale is not written canonically", () => {
    const r = createCopyRuntime({ namespaces: [filesCopy], locale: "EN" });
    expect(r.ok ? undefined : r.error.kind).toBe("missing_locale");
    expect(r.ok ? undefined : r.error.message).toContain('write "en"');
  });

  describe("a built-in translation that does not fit its catalog", () => {
    const broken: CopyNamespace = {
      id: "broken",
      baseLocale: "en",
      messages: { a: "A", b: "B {n}" },
      translations: { de: { a: "A", extra: "E" }, fr: { a: "A", b: "B {n}" } },
    };

    it("is not served, and createCopyRuntime names its keys", () => {
      const r = createCopyRuntime({ namespaces: [broken], locale: "de" });
      expect(r.ok ? undefined : r.error.kind).toBe("missing_locale");
      expect(r.ok ? undefined : r.error.message).toContain("b, extra");
    });

    it("is left out of the supported locales", () => {
      expect(supportedLocales([broken])).toEqual(["en", "fr"]);
    });

    it("is replaced by a pack for its locale", () => {
      const pack = { ns: "broken", locale: "de", messages: { a: "A", b: "B {n}!" } };
      const r = runtime({ namespaces: [broken], packs: [pack], locale: "de" });
      expect(r.text({ ns: "broken", key: "b", args: { n: 1 } })).toBe("B 1!");
    });
  });

  it("lists the locales every namespace serves, in the first namespace's order", () => {
    expect(supportedLocales([filesCopy, statusCopy])).toEqual(["en", "de"]);
    expect(supportedLocales([filesCopy, statusCopy], [filesEs])).toEqual(["en", "de"]);
    expect(supportedLocales([filesCopy, statusCopy], [filesEs, statusEs])).toEqual([
      "en",
      "de",
      "es",
    ]);
    expect(supportedLocales([])).toEqual([]);
  });

  it("counts a locale of a namespace with content only where content exists", () => {
    const pack = translate(statusCopy, "fr", { working: "Travaille", idle: "Prêt" });
    expect(supportedLocales([statusCopy], [pack])).toEqual(["en", "de"]);
  });
});

describe("defineCopy", () => {
  it("treats a non-canonical locale and the base locale as a translation as bugs", () => {
    expect(
      isInvariantError(thrown(() => defineCopy({ id: "x", baseLocale: "en-us", messages: {} }))),
    ).toBe(true);
    expect(
      isInvariantError(
        thrown(() =>
          defineCopy({
            id: "x",
            baseLocale: "en",
            messages: { a: "A" },
            translations: { en: { a: "A" } },
          }),
        ),
      ),
    ).toBe(true);
  });

  it("treats two namespaces with one id as a bug", () => {
    const twin = defineCopy({ id: "files", baseLocale: "en", messages: { a: "A" } });
    const e = thrown(() => createCopyRuntime({ namespaces: [filesCopy, twin], locale: "en" }));
    expect(isInvariantError(e)).toBe(true);
  });
});

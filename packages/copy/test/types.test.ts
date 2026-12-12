// Type-level checks of the catalog API. tsc checks them in the typecheck; each @ts-expect-error fails
// the typecheck if the error it expects disappears. Vitest runs the file for the runtime lines.
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type ArgsOf,
  type Copy,
  createCopyRuntime,
  defineCopy,
  type MessageRef,
  msg,
  type Placeholders,
  translate,
} from "../src/index.ts";
import { filesCopy, type StatusContent, statusCopy } from "./support/namespaces.ts";

describe("msg", () => {
  it("takes exactly the arguments of the message", () => {
    expectTypeOf(msg(filesCopy, "title")).toEqualTypeOf<MessageRef<"files">>();
    msg(filesCopy, "greeting", { name: "Ada" });
    msg(filesCopy, "count", { count: 3 });
    msg(filesCopy, "kind", { kind: "folder", name: "docs" });
    msg(filesCopy, "terms", { action: "signing" });
    // @ts-expect-error a missing argument
    msg(filesCopy, "greeting");
    // @ts-expect-error a missing field in the arguments
    msg(filesCopy, "kind", { kind: "file" });
    // @ts-expect-error an extra argument to a message without placeholders
    msg(filesCopy, "title", { name: "Ada" });
    // @ts-expect-error an extra field in the arguments
    msg(filesCopy, "greeting", { name: "Ada", age: 3 });
    // @ts-expect-error a wrong select case
    msg(filesCopy, "kind", { kind: "link", name: "x" });
    // @ts-expect-error the plural variable is a number
    msg(filesCopy, "count", { count: "3" });
    // @ts-expect-error an unknown key
    msg(filesCopy, "nope");
    expect(msg(filesCopy, "title")).toEqual({ ns: "files", key: "title" });
  });

  it("reads placeholders, plural and select variables from the literal catalog", () => {
    type Kind = ArgsOf<(typeof filesCopy)["messages"]["kind"]>;
    expectTypeOf<Kind>().toEqualTypeOf<{
      readonly name: string | number;
      readonly kind: "file" | "folder";
    }>();
    type Count = ArgsOf<(typeof filesCopy)["messages"]["count"]>;
    expectTypeOf<Count>().toEqualTypeOf<{ readonly count: number }>();
  });
});

describe("placeholders", () => {
  it("are only the names the runtime fills", () => {
    expectTypeOf<Placeholders<"Hello { name } and {{x}}">>().toEqualTypeOf<"x">();
    expectTypeOf<Placeholders<"{a}{_b}{c1}{1c}{currency-code}{}">>().toEqualTypeOf<
      "a" | "_b" | "c1"
    >();
    const ns = defineCopy({
      id: "price",
      baseLocale: "en",
      messages: { price: "Price: {amount} {currency-code}" },
    });
    msg(ns, "price", { amount: 1200 });
    // @ts-expect-error a brace that is no placeholder takes no argument
    msg(ns, "price", { amount: 1200, "currency-code": "EUR" });
  });
});

describe("defineCopy", () => {
  it("rejects a catalog declared without as const", () => {
    const widened = { title: "Files", greeting: "Hello, {name}" };
    // @ts-expect-error the messages' types are string, so no argument could be checked
    defineCopy({ id: "widened", baseLocale: "en", messages: widened });
    const literal = { title: "Files", greeting: "Hello, {name}" } as const;
    const ns = defineCopy({ id: "literal", baseLocale: "en", messages: literal });
    // @ts-expect-error a missing argument, caught because the catalog is literal
    msg(ns, "greeting");
    const dynamic: Readonly<Record<string, string>> = { title: "Files" };
    expect(defineCopy({ id: "dynamic", baseLocale: "en", messages: dynamic }).id).toBe("dynamic");
  });
});

describe("translations", () => {
  it("must name every key, no other key, and the same select cases", () => {
    translate(filesCopy, "fr", {
      title: "Fichiers",
      greeting: "Bonjour, {name}",
      count: { plural: "count", forms: { one: "{count} fichier", other: "{count} fichiers" } },
      kind: { select: "kind", cases: { file: "Un fichier {name}", folder: "Un dossier {name}" } },
      terms: { rich: "Lisez les <link>conditions</link> avant {action}." },
    });
    // @ts-expect-error a missing translation key
    translate(filesCopy, "fr", { title: "Fichiers" });
    translate(filesCopy, "fr", {
      title: "Fichiers",
      greeting: "Bonjour, {name}",
      count: { plural: "count", forms: { other: "{count} fichiers" } },
      // @ts-expect-error a select case the base locale does not have
      kind: { select: "kind", cases: { file: "Un fichier {name}", link: "Un lien {name}" } },
      terms: { rich: "Lisez les <link>conditions</link> avant {action}." },
    });
    translate(filesCopy, "fr", {
      title: "Fichiers",
      greeting: "Bonjour, {name}",
      count: { plural: "count", forms: { other: "{count} fichiers" } },
      kind: { select: "kind", cases: { file: "Un fichier {name}", folder: "Un dossier {name}" } },
      terms: { rich: "Lisez les <link>conditions</link> avant {action}." },
      // @ts-expect-error a key the catalog does not have
      extra: "x",
    });
    const ns = defineCopy({
      id: "fixture",
      baseLocale: "en",
      messages: { a: "A", b: "B" },
      // @ts-expect-error a built-in translation missing a key
      translations: { de: { a: "A" } },
    });
    expect(ns.id).toBe("fixture");
  });
});

describe("Copy", () => {
  it("checks arguments at the call and types content", () => {
    const runtime = createCopyRuntime({ namespaces: [filesCopy, statusCopy], locale: "en" });
    if (!runtime.ok) throw new Error(runtime.error.message);
    const files = runtime.value.bind(filesCopy);
    expectTypeOf(files).toEqualTypeOf<Copy<(typeof filesCopy)["messages"]>>();
    expect(files.t("greeting", { name: "Ada" })).toBe("Hello, Ada");
    // @ts-expect-error a missing argument
    expect(files.t("greeting")).toBe("Hello, {name}");
    // @ts-expect-error an unknown key
    expect(() => files.t("nope")).toThrow("no message");
    const status = runtime.value.bind(statusCopy);
    expectTypeOf(status.content()).toEqualTypeOf<StatusContent>();
    expect(status.content().footer.note).toBe("Made with care");
  });
});

// Message catalogs, their translations and references to their messages. Every type-level rule lives
// here: placeholders, plural variables, select cases and rich tags are read from the catalog's literal
// types, so a wrong call fails to compile.
import { InvariantError } from "@keel-kit/result/invariant";
import { isCanonicalLocale } from "./locale.ts";

/** The plural categories of `Intl.PluralRules`, in CLDR order. */
export const PLURAL_CATEGORIES: readonly ["zero", "one", "two", "few", "many", "other"] = [
  "zero",
  "one",
  "two",
  "few",
  "many",
  "other",
] as const;
export type PluralCategory = (typeof PLURAL_CATEGORIES)[number];

/** One string per plural category of the locale; `other` is always present. */
export interface PluralForms {
  readonly zero?: string;
  readonly one?: string;
  readonly two?: string;
  readonly few?: string;
  readonly many?: string;
  readonly other: string;
}

/** One string per value of a select variable. The variable takes exactly these keys. */
export type SelectCases = Readonly<Record<string, string>>;

/**
 * One message. A string with `{name}` placeholders; a plural over the number variable `plural`; a
 * select over the variable `select`; or a rich string whose `<tag>text</tag>` slots the renderer fills.
 */
export type MessageSource =
  | string
  | { readonly plural: string; readonly forms: PluralForms }
  | { readonly select: string; readonly cases: SelectCases }
  | { readonly rich: string };

export type Catalog = Readonly<Record<string, MessageSource>>;

/** A value for a placeholder. A number is written with the locale's digit grouping. */
export type ArgValue = string | number;

type Letter =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z"
  | "A"
  | "B"
  | "C"
  | "D"
  | "E"
  | "F"
  | "G"
  | "H"
  | "I"
  | "J"
  | "K"
  | "L"
  | "M"
  | "N"
  | "O"
  | "P"
  | "Q"
  | "R"
  | "S"
  | "T"
  | "U"
  | "V"
  | "W"
  | "X"
  | "Y"
  | "Z";
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
type IsNameRest<S extends string> = S extends `${infer H}${infer R}`
  ? H extends Letter | Digit | "_"
    ? IsNameRest<R>
    : false
  : true;
/** True for a placeholder name the runtime fills: a letter or `_`, then letters, digits and `_`. */
type IsName<S extends string> = S extends `${infer H}${infer R}`
  ? H extends Letter | "_"
    ? IsNameRest<R>
    : false
  : false;
type CollectPlaceholders<S extends string, Acc> = S extends `${string}{${infer Rest}`
  ? Rest extends `${infer P}}${infer R}`
    ? IsName<P> extends true
      ? CollectPlaceholders<R, Acc | P>
      : CollectPlaceholders<Rest, Acc>
    : Acc
  : Acc;

/**
 * The names of the `{name}` placeholders in a string type, read the way the runtime reads them: a name is
 * letters, digits and `_`, not starting with a digit. Other braces (`{ name }`, `{currency-code}`) are
 * no placeholder, take no argument and stay as written; the catalog contract reports them.
 */
export type Placeholders<S extends string> = CollectPlaceholders<S, never>;

type ValuesOf<O> = O[keyof O] & string;
type Simplify<O> = { readonly [K in keyof O]: O[K] } & {};

/** The arguments a message takes, by name. */
export type ArgsOf<S> = S extends string
  ? { readonly [P in Placeholders<S>]: ArgValue }
  : S extends { readonly plural: infer V extends string; readonly forms: infer F }
    ? Simplify<
        { readonly [P in Exclude<Placeholders<ValuesOf<F>>, V>]: ArgValue } & {
          readonly [P in V]: number;
        }
      >
    : S extends { readonly select: infer V extends string; readonly cases: infer Cs }
      ? Simplify<
          { readonly [P in Exclude<Placeholders<ValuesOf<Cs>>, V>]: ArgValue } & {
            readonly [P in V]: keyof Cs & string;
          }
        >
      : S extends { readonly rich: infer R extends string }
        ? { readonly [P in Placeholders<R>]: ArgValue }
        : never;

/** The rest arguments of a call: none for a message without arguments, else exactly its arguments. */
export type ArgsTuple<S> = [keyof ArgsOf<S>] extends [never] ? [] : [args: ArgsOf<S>];

/** What a translation of one message must look like: the same kind, variable and select cases. */
export type TranslationOf<S> = S extends string
  ? string
  : S extends { readonly plural: infer V extends string }
    ? { readonly plural: V; readonly forms: PluralForms }
    : S extends { readonly select: infer V extends string; readonly cases: infer Cs }
      ? { readonly select: V; readonly cases: { readonly [K in keyof Cs]: string } }
      : S extends { readonly rich: string }
        ? { readonly rich: string }
        : never;

/** A whole catalog in another locale: every key, no other key. */
export type Translation<C extends Catalog> = { readonly [K in keyof C]: TranslationOf<C[K]> };

/**
 * A namespace of messages: its base locale's catalog, its built-in translations and, optionally, typed
 * structured content per locale. `T` is the content's type; it defaults to `unknown` here, while a namespace
 * declared by `defineCopy` without content has `never`.
 */
export interface CopyNamespace<
  Id extends string = string,
  C extends Catalog = Catalog,
  T = unknown,
> {
  readonly id: Id;
  readonly baseLocale: string;
  readonly messages: C;
  readonly translations: Readonly<Record<string, Translation<C>>>;
  readonly content?: Readonly<Record<string, T>>;
}

export interface CopyDefinition<Id extends string, C extends Catalog, T> {
  readonly id: Id;
  readonly baseLocale: string;
  readonly messages: C;
  /** Built-in translations by locale. The base locale is not listed here. */
  readonly translations?: Readonly<Record<string, NoInfer<Translation<C>>>>;
  /** Structured content by locale, the base locale included. */
  readonly content?: Readonly<Record<string, T>>;
}

/** True when a message's wording or variable has the type `string`, not a literal. */
type IsWidened<S> = S extends string
  ? string extends S
    ? true
    : false
  : S extends { readonly plural: infer V extends string; readonly forms: infer F }
    ? string extends V | ValuesOf<F>
      ? true
      : false
    : S extends { readonly select: infer V extends string; readonly cases: infer Cs }
      ? string extends V | ValuesOf<Cs>
        ? true
        : false
      : S extends { readonly rich: infer R extends string }
        ? string extends R
          ? true
          : false
        : false;

/**
 * The keys of a catalog whose types were widened to `string`, which happens when a catalog object is
 * declared without `as const`: its placeholders, plural forms and select cases can no longer be read,
 * so every argument check would silently pass. A catalog typed with `string` keys is deliberately
 * dynamic and is not checked.
 */
type WidenedKeys<C> = string extends keyof C
  ? never
  : { [K in keyof C]-?: true extends IsWidened<C[K]> ? K : never }[keyof C];

/** What `defineCopy` demands of a widened message, so the compiler error names the fix. */
type WidenedMessage =
  "this message's type is string, not its literal text: declare the catalog object with `as const`";

/** Rejects a catalog whose message types were widened; `unknown` for a literal catalog. */
type LiteralCatalog<C> = [WidenedKeys<C>] extends [never]
  ? unknown
  : { readonly messages: { readonly [K in WidenedKeys<C>]: WidenedMessage } };

function assertLocale(locale: string, what: string): void {
  if (!isCanonicalLocale(locale))
    throw new InvariantError(`${what}: "${locale}" is not a canonical locale tag`);
}

/**
 * Declares a namespace. The catalog's literal types drive every argument check, so a catalog object
 * declared apart from the call must be written `as const`; one whose messages are typed `string` fails
 * to compile with {@link WidenedMessage}.
 */
export function defineCopy<const Id extends string, const C extends Catalog, T = never>(
  o: CopyDefinition<Id, C, T> & LiteralCatalog<NoInfer<C>>,
): CopyNamespace<Id, C, T> {
  if (o.id.trim() === "") throw new InvariantError("defineCopy: the namespace id is blank");
  assertLocale(o.baseLocale, `defineCopy(${o.id})`);
  const translations = o.translations ?? {};
  for (const locale of Object.keys(translations)) {
    assertLocale(locale, `defineCopy(${o.id})`);
    if (locale === o.baseLocale)
      throw new InvariantError(`defineCopy(${o.id}): the base locale is listed as a translation`);
  }
  for (const locale of Object.keys(o.content ?? {})) assertLocale(locale, `defineCopy(${o.id})`);
  const ns: CopyNamespace<Id, C, T> = {
    id: o.id,
    baseLocale: o.baseLocale,
    messages: o.messages,
    translations,
  };
  return o.content === undefined ? ns : { ...ns, content: o.content };
}

/**
 * A translation registered by an app for one namespace and locale. `messages` and `content` are
 * checked against the namespace when the runtime is created, so a pack may also come from a file.
 */
export interface TranslationPack<Id extends string = string> {
  readonly ns: Id;
  readonly locale: string;
  readonly messages: unknown;
  readonly content?: unknown;
}

/** Builds a typed pack for a namespace; the compiler checks every key, variable and select case. */
export function translate<Id extends string, C extends Catalog, T>(
  ns: CopyNamespace<Id, C, T>,
  locale: string,
  m: Translation<C>,
  content?: T,
): TranslationPack<Id> {
  assertLocale(locale, `translate(${ns.id})`);
  const pack: TranslationPack<Id> = { ns: ns.id, locale, messages: m };
  return content === undefined ? pack : { ...pack, content };
}

/** A message by namespace id and key, with its arguments: what a component receives instead of text. */
export interface MessageRef<Id extends string = string> {
  readonly ns: Id;
  readonly key: string;
  readonly args?: Readonly<Record<string, ArgValue>>;
}

/** Words a person or the agent wrote, shown as they are. */
export interface DataLabel {
  readonly data: string;
}

/** Every word shown: a message of a catalog, or data shown as is. */
export type Label = MessageRef | DataLabel;

/** A typed reference to one message; its arguments are checked against the catalog. */
export function msg<Id extends string, C extends Catalog, K extends keyof C & string>(
  ns: CopyNamespace<Id, C>,
  key: K,
  ...args: ArgsTuple<C[K]>
): MessageRef<Id>;
export function msg(
  ns: CopyNamespace,
  key: string,
  ...args: [Readonly<Record<string, ArgValue>>?]
): MessageRef {
  const [a] = args;
  return a === undefined ? { ns: ns.id, key } : { ns: ns.id, key, args: a };
}

/** True for a MessageRef, false for words shown as data. */
export function isMessageRef(l: Label): l is MessageRef {
  return !("data" in l);
}

/**
 * Whether a value from outside the type system is shaped as a Label: `{ data: string }`, or a message
 * reference with a non-blank string `ns` and `key` and, when present, `args` as an object. A value with
 * `data` and also `ns` or `key` is neither: a reader would show the data and drop the reference.
 */
export function isLabel(value: unknown): value is Label {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const named = Object.hasOwn(value, "ns") || Object.hasOwn(value, "key");
  if (Object.hasOwn(value, "data")) return !named && typeof Reflect.get(value, "data") === "string";
  const ns: unknown = Reflect.get(value, "ns");
  const key: unknown = Reflect.get(value, "key");
  const args: unknown = Reflect.get(value, "args");
  return (
    typeof ns === "string" &&
    ns.trim() !== "" &&
    typeof key === "string" &&
    key.trim() !== "" &&
    (args === undefined || (typeof args === "object" && args !== null && !Array.isArray(args)))
  );
}

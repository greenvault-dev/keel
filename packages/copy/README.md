# @keel-kit/copy

## Purpose

Every word an app shows, typed. A namespace is a catalog of messages in its base locale, with built-in
translations and, optionally, structured content per locale. Placeholders, plural forms, select cases and rich
slots are read from the catalog's literal types, so a missing or extra argument, a wrong select case, an unknown
key or an incomplete translation fails to compile. Apps register translation packs by namespace id, a locale is
negotiated once with no fallback chain, and a `Label` is either a reference to a message or words shown as they
are. copy is the only owner of `MessageRef`, `Label`, the `Formatter` interface and its one Intl implementation,
`createFormatter`. `./react` provides it all to components.

## Install

```sh
pnpm add @keel-kit/copy @keel-kit/base @keel-kit/result zod
pnpm add react @types/react           # only for @keel-kit/copy/react
pnpm add -D @keel-kit/contract-kit    # only for the contracts in @keel-kit/copy/testing
```

Pin exact versions in applications; inside keel, `@keel-kit/base`, `@keel-kit/result` and `zod` are caret
peers. `react`, `@types/react` (react ships no declarations, and `./react`'s import them) and
`@keel-kit/contract-kit` are optional peers. Available once keel's packages are published.
Node 22.18 or newer, or any runtime with full `Intl` data (`PluralRules`, `RelativeTimeFormat`, `ListFormat`).

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/copy` | neutral | `@keel-kit/base`, `@keel-kit/result`, `zod` |
| `@keel-kit/copy/react` | neutral | `react` (optional peer), `@keel-kit/base` |
| `@keel-kit/copy/testing` | neutral | `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/copy/testing/locale-store` | neutral | nothing |
| `@keel-kit/copy/testing/formatter` | neutral | `@keel-kit/base/testing/clock` |

## API

```ts
// Catalogs
type MessageSource = string | { plural: string; forms: PluralForms } | { select: string; cases: SelectCases } | { rich: string };
type Catalog = Readonly<Record<string, MessageSource>>;
const PLURAL_CATEGORIES: readonly ["zero", "one", "two", "few", "many", "other"];
interface PluralForms { zero?; one?; two?; few?; many?: string; other: string }
type SelectCases = Readonly<Record<string, string>>;
type ArgValue = string | number;
type Placeholders<S>;      // the {name} placeholders of a string: letters, digits and _, not starting with a digit
type ArgsOf<S>;            // the arguments of one message, by name
type ArgsTuple<S>;         // [] for a message without arguments, else [args: ArgsOf<S>]
type Translation<C>;       // every key of C, the same kind, plural variable and select cases

interface CopyNamespace<Id extends string = string, C extends Catalog = Catalog, T = unknown> {
  id: Id; baseLocale: string; messages: C; translations: Readonly<Record<string, Translation<C>>>;
  content?: Readonly<Record<string, T>> }
function defineCopy<const Id, const C extends Catalog, T = never>(o: { id: Id; baseLocale: string; messages: C;
  translations?: Record<string, Translation<C>>; content?: Record<string, T> }): CopyNamespace<Id, C, T>;
  // a catalog whose message types are string (declared without `as const`) fails to compile
interface TranslationPack<Id extends string = string> { ns: Id; locale: string; messages: unknown; content?: unknown }
function translate(ns: CopyNamespace<Id, C, T>, locale: string, m: Translation<C>, content?: T): TranslationPack<Id>;

// Labels
interface MessageRef<Id extends string = string> { ns: Id; key: string; args?: Readonly<Record<string, ArgValue>> }
interface DataLabel { data: string }      // words a person or the agent wrote, shown as is
type Label = MessageRef | DataLabel;
function msg(ns: CopyNamespace<Id, C>, key: K, ...args: ArgsTuple<C[K]>): MessageRef<Id>;
function isMessageRef(l: Label): l is MessageRef;
function isLabel(value: unknown): value is Label;   // shape check of a Label from outside the type system; refuses data with ns or key, and a blank ns or key
type RichSegment = { text: string } | { tag: string; text: string };

// Runtime
const CopyFailures: Failures<{ missing_locale: {}; missing_namespace: {};
  invalid_pack: { ns: string; locale: string; keys: string[] } }>;
type CopyFailure = FailureOf<typeof CopyFailures>;
interface Copy<C extends Catalog, T = never> { locale: string;
  t(key: K, ...a: ArgsTuple<C[K]>): string; rich(key: K, ...a: ArgsTuple<C[K]>): readonly RichSegment[]; content(): T }
interface CopyRuntime { locale: string; bind(ns): Copy<C, T>; text(l: Label): string; segments(l: Label): readonly RichSegment[] }
function createCopyRuntime(o: { namespaces: readonly CopyNamespace[]; packs?: readonly TranslationPack[] | undefined;
  locale: string }): Result<CopyRuntime, CopyFailure>;
function supportedLocales(ns: readonly CopyNamespace[], packs?: readonly TranslationPack[]): readonly string[];

// Locales
function negotiateLocale(requested: readonly string[], supported: readonly string[], defaultLocale: string): string;
function canonicalLocale(tag: string): string | undefined;
interface LocaleChoice { locale: string }                 // a canonical tag, or "system"
const localeChoiceSchema: z.ZodType<LocaleChoice>;
interface LocaleStore { load(): Promise<LocaleChoice | null>; save(c: LocaleChoice): Promise<void> }

// Formatter
const TIME_STYLES: readonly ["compact", "relative", "clock"];
const LIST_STYLES: readonly ["and", "unit"];
interface Formatter { readonly locale: string; time(d: Date, style: TimeStyle): string; count(n: number): string;
  list(items: readonly string[], style?: ListStyle): string }   // style "and" by default
function createFormatter(locale: string, clock: Pick<Clock, "now">, o?: { timeZone?: string }): Formatter;
```

### Writing a namespace

```ts
const messages = {
  title: "Files",
  greeting: "Hello, {name}",
  count: { plural: "count", forms: { one: "{count} file", other: "{count} files" } },
  kind: { select: "kind", cases: { file: "A file named {name}", folder: "A folder named {name}" } },
  terms: { rich: "Read the <link>terms</link> before {action}." },
} as const;

export const filesCopy: CopyNamespace<"files", typeof messages, never> = defineCopy({
  id: "files",
  baseLocale: "en",
  messages,
  translations: { de: { title: "Dateien", greeting: "Hallo, {name}", /* every key */ } },
});

msg(filesCopy, "count", { count: 3 });                // MessageRef<"files">
msg(filesCopy, "kind", { kind: "link", name: "x" });  // compile error: no such case
```

- **`as const`**: the argument checks read the catalog's literal types. A catalog object declared apart from
  `defineCopy` must be written `as const`; without it its messages are typed `string`, and `defineCopy` fails to
  compile with a message saying so. A catalog typed `Record<string, …>` is taken as deliberately dynamic and
  gets no argument checks.
- **Placeholders** are `{name}`: letters, digits and `_`, not starting with a digit. A brace anywhere else
  (`{ name }`, `{currency-code}`) is no placeholder: it takes no argument, so passing one fails to compile, it
  stays as written in the output, and the catalog contract reports it. A string argument is inserted as is; a number with the locale's digit grouping, the same as
  `Formatter.count` (pass ids and years as strings). A placeholder without an argument stays as written.
- **Plural**: `plural` names a number argument; the form is chosen by `Intl.PluralRules` for the locale, `other`
  when the category has no form. A form writes the number as `{count}` like any placeholder.
- **Select**: `select` names an argument that takes exactly the keys of `cases`. A value without a case falls to an
  `other` case when there is one; otherwise it is a bug. The other arguments are the placeholders of every case
  together, so a call passes all of them whichever case it picks (`{ state: "away", name }` even when the `away`
  case does not show `name`).
- **Rich**: `<tag>text</tag>` slots, not nested. `rich()` and `segments()` return text runs and tagged slots for the
  renderer to wrap; `t()` and `text()` keep the slot's text and drop the tag. Arguments are filled in after the
  slots are split, so an argument can never open one.
- **Content** is a typed object per locale (navigation, legal text, long copy). The namespace's `content()` returns
  it for the runtime's locale. Annotate the record (`Record<string, MyContent>`) so every locale is checked
  against one type.
- **isolatedDeclarations.** A package compiled with it cannot export `defineCopy(...)` without a type. Write the
  catalog as an `as const` object and annotate the namespace with `CopyNamespace<Id, typeof messages, T>`, as
  above. An app without the option can write `export const filesCopy = defineCopy({...})`.
- **Locale tags** are canonical BCP 47 (`en-GB`, not `en-gb`). A non-canonical tag in `defineCopy` or `translate`
  is a bug and throws an `InvariantError`.

### The runtime

`createCopyRuntime` returns a `Result`: narrow it on `ok` before reading `value`, and handle `error` (a
`CopyFailure` with `kind` and `message`) in the other branch.

```ts
const created = createCopyRuntime({ namespaces: [filesCopy], locale: "de" });
if (!created.ok) {
  // a startup problem, such as a broken pack: report it, or fall back to the base locale
  throw new Error(`${created.error.kind}: ${created.error.message}`);
}
const files = created.value.bind(filesCopy);
files.t("greeting", { name: "Ada" });
```

The early exit must be one TypeScript knows never returns, such as `throw` or `return`. A call like
`process.exit(1)` narrows only when its declared return type is `never` (with `@types/node` it is); otherwise
`created.value` stays a type error after the `if`.

It checks everything once, for one locale:

- a pack naming a namespace that is not registered: `missing_namespace`;
- a pack whose messages miss a key, add one, or change a kind, plural variable or select case, whose content
  differs in structure from the base locale's, or whose locale tag is not canonical: `invalid_pack`, with the
  offending keys or content paths in `keys`. Packs are parsed with zod, so a pack may come from a JSON file;
- a namespace that does not serve the locale: `missing_locale`. A namespace with content serves a locale only
  where it has content for it. A built-in translation that misses a key, adds one or changes a message's shape
  serves nothing (the type check rules this out for literal translations, not for ones read from JSON or
  cast), so a locale is complete or absent; the failure message names the offending keys.

These are checks of shape. The runtime does not compare a pack's wording with the base locale: a pack that
renames a placeholder (`Bonjour, {nom}`) or a rich tag is accepted and shows it as written. The catalog contract
catches that, so run it over every pack you ship, and over packs loaded at run time before you register them.

`locale` is matched exactly, so it must be a canonical tag: `EN` or `en-us` fails with `missing_locale`, and the
message names the canonical form.

A pack replaces the namespace's built-in messages for its locale. Two namespace objects with one id, or two packs
for one namespace and locale, are bugs and throw. After creation nothing fails for an expected reason: a
`MessageRef` to a key or namespace the runtime does not hold, or `bind` on an unregistered namespace, is a bug and
throws an `InvariantError`.

`supportedLocales` is the intersection: the locales every namespace serves with the packs, in the first
namespace's order.

Lookups read only a catalog's, a select's and an argument object's own keys, since a `MessageRef`'s arguments
may arrive as data: a select value or placeholder named `toString` or `constructor` behaves like any other
name without a case or an argument.

### Negotiation

`negotiateLocale(requested, supported, defaultLocale)` takes the person's tags in order of preference. For each
tag in turn: an exact match ignoring case, then the tag with subtags removed from the end (`de-CH` → `de`), then the
first supported tag of the same language (`pt` → `pt-BR`). The first requested tag that matches anything wins;
otherwise the default. There is no fallback chain at message level: a runtime serves one locale, complete.

The same-language step ignores the script: with `en` and `zh-Hans` supported, a request for `zh-Hant-TW` gets
`zh-Hans`, Simplified script for a Traditional reader. An app that serves one Chinese script and would rather fall
back to its default for the other leaves the other script's tags out of `requested`, or serves both scripts.

### Formatter

`createFormatter` is the only implementation. `clock` is `Pick<Clock, "now">` from base; `timeZone` (IANA) decides
calendar days and times of day and defaults to the platform's.

| Style | en | de |
|---|---|---|
| `clock` | `3:04 PM` | `15:04` |
| `compact`, today | `9:30 AM` | `9:30` |
| `compact`, this year | `Jan 9` | `9. Jan.` |
| `compact`, earlier | `Dec 24, 2025` | `24. Dez. 2025` |
| `relative`, under a minute either way | `now` | `jetzt` |
| `relative` | `5 minutes ago`, `in 3 hours`, `yesterday`, `2 weeks ago`, `2 months ago`, `2 years ago` | `vor 5 Minuten`, `in 3 Stunden`, `gestern`, `vor 2 Wochen`, … |
| `count(1234567.5)` | `1,234,567.5` | `1.234.567,5` |
| `list(["a","b","c"])` | `a, b, and c` | `a, b und c` |
| `list(["a","b","c"], "unit")` | `a, b, c` | `a, b und c` |

`unit` joins facts read one after another, such as the parts of an accessible name, the way the locale writes a
list of measures; `and` (the default) joins items that belong together.

Relative units step at 60 minutes, 24 hours, 7 days, 30 days and 365 days, rounded. An invalid locale, time zone
or Date is a bug and throws an `InvariantError`.

### ./react

```ts
function CopyProvider(p: CopyProviderProps): ReactElement;
interface CopyProviderProps { namespaces: readonly CopyNamespace[]; defaultLocale: string;
  // every optional prop also accepts undefined, so a wrapper can pass its own through
  packs?: readonly TranslationPack[]; store?: LocaleStore; onStoreError?: (e: unknown) => void;
  clock?: Pick<Clock, "now">; systemLocales?: () => readonly string[]; children?: ReactNode }
function useCopy(ns: CopyNamespace<string, C, T>): Copy<C, T>;
function useLabel(): LabelResolver;             // { text(l: Label): string; segments(l: Label): readonly RichSegment[] }
function useLocale(): LocaleState;              // { locale; choice; supported; ready; setLocale(c): Promise<void> }
function useFormatter(): Formatter;
```

The provider negotiates the person's choice, or for `"system"` the platform's languages (`systemLocales`, by
default `Intl`'s resolved locale), against `supportedLocales`, falling back to `defaultLocale`. It renders at once
with `"system"` and reads `store` once after mounting; `ready` is false until that read finishes, so a boot gate
can wait for it. A failed or invalid read stays on `"system"` and goes to `onStoreError`. `setLocale` switches at
once, then saves; saves run one after another, so the stored choice is always the latest pick, and each call
rejects with its own save's error. A choice made before the store answers wins over the
answer. `setLocale` takes a canonical tag or `"system"`; anything else is a bug and throws an `InvariantError` that
names the canonical form (`canonicalLocale` gives it). The clock defaults to base's `systemClock()`.

`defaultLocale` must be a canonical tag that every namespace serves, with the packs. It is checked on every render,
not only when negotiation falls through to it, so a wrong default fails on the developer's machine whatever its
languages. That, a runtime that cannot be built (a broken pack), and a hook outside a provider are bugs and throw
an `InvariantError` while rendering.

`namespaces` and `packs` are compared item by item on each render, so writing them inline
(`namespaces={[inbox, settings]}`) is fine: the runtime, the values of `useCopy`, `useLabel` and `useLocale`, and
`setLocale` keep their identity until a namespace or pack is added, removed, replaced or moved. An inline `clock`
is not compared: pass a stable one, or the Formatter is rebuilt on every render.

## Seams

`keel.seams` is `["locale-store", "formatter"]`.

- **LocaleStore**: where the choice persists. An implementation parses what it reads with `localeChoiceSchema`.
- **Formatter**: `createFormatter` is its only implementation; renderers take a `Formatter` and default to it.
- **Clock** (`now` only) comes from base, for relative and compact times.
- **Namespaces and packs** come from the app and from each package that ships words; `defaultLocale` from the app.

```ts
// ./testing
// o?: contract-kit's RunOptions { label?; skip?; timeoutMs? }; label is appended to the suite title
catalogContract, describeCatalogConformance(make, api, o?)          // subject: { namespaces; packs? }
localeStoreContract, describeLocaleStoreConformance(make, api, o?)  // make returns an empty store
formatterContract, describeFormatterConformance(make, api, o?)      // make returns (locale, nowMs, { timeZone }) => Formatter
// ./testing/locale-store   memoryLocaleStore(init?: LocaleChoice): LocaleStore
// ./testing/formatter      fixedFormatter(locale: string, nowMs: number, o?: { timeZone?: string }): Formatter
```

Every package that ships a namespace runs the catalog contract over it, and every app over all its namespaces plus
its packs:

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCatalogConformance } from "@keel-kit/copy/testing";

describeCatalogConformance(() => ({ namespaces: [filesCopy, statusCopy], packs: [filesEs] }), vitestApi);
```

Every suite is titled after its contract, `catalog`. A file with several `describeCatalogConformance` calls gives
each a `label` (`{ label: "with the es pack" }`) so their failures can be told apart.

The catalog contract checks, listing every problem with its namespace, locale and key: every pack names a
registered namespace and fits its catalog; every built-in translation has every key of the catalog, no other
key, and the base locale's kind, variable and select cases for each, and every base message has a known shape;
placeholders and the plural or select variable match the base locale in
every locale, and braces appear only in placeholders; rich tags match and are well formed; plural forms are exactly
the locale's `Intl.PluralRules` categories; select cases are the same everywhere; content exists for every locale
and has the base locale's structure; no string is empty or padded with spaces; every namespace serves the same
locales; and every locale resolves through the runtime, with a registered pack being what it serves.

`fixedFormatter` is `createFormatter` over base's fake clock, never moving. The memory store copies choices in and
out, like a store that serialises them.

## Testing

The tests and the catalog-cost script live in the source repository, not in the published package.

- `test/types.test.ts`: type-level checks, verified by the typecheck: a missing or extra argument, a wrong select
  case, a string for a plural variable, `msg()` and `t()` with an unknown key, and a translation with a missing key,
  an extra key or a foreign select case each fail to compile (`@ts-expect-error`); `content()` is typed; a brace
  that is no placeholder takes no argument; a catalog declared without `as const` is rejected.
- `test/catalog.contract.test.ts`, `test/formatter.contract.test.ts`, `test/locale-store.contract.test.ts`: the
  fixture namespaces with and without packs, `createFormatter` and `fixedFormatter`, and `memoryLocaleStore`
  through their contracts.
- `test/catalog-cases.test.ts`: each catalog contract case on a namespace that breaks its rule reports it.
- `test/runtime.test.ts`: rendering, every failure kind of `createCopyRuntime`, pack precedence, the bugs that
  throw, `supportedLocales`. `test/locale.test.ts`: negotiation, one test per case, and `localeChoiceSchema`.
  `test/choice.test.ts`: the provider's choice session (stored choice, a pick before the read, failed reads,
  saves kept in order behind a held save, the message for a non-canonical pick).
  `test/formatter.test.ts`: the clock is read on every call; invalid input throws.
- `test/react.test.ts`: the provider rendered with `react-dom/server`: a registered pack is what `useCopy` and
  `useLabel` return, system negotiation, the default, `ready` before the store read, the bugs that throw (an
  unsupported default locale even when negotiation never reaches it), optional props passed as `undefined`. There
  is no DOM in the test environment, so the store read after mounting is covered by the session test, and the
  identities kept across re-renders by `test/same-items.test.ts`, which tests the item-by-item comparison behind
  them.

Typecheck cost of a large catalog: `test/support/catalog-cost.ts` (`pnpm --filter @keel-kit/copy run
catalog-cost`) generates a 5-key and a 500-key namespace under the temp folder and runs `tsc
--extendedDiagnostics` on each. Each file declares a namespace with a full translation and calls `msg()` once per
key; 70% plain strings with zero to two placeholders, 15% plural, 10% select, 5% rich. A step of the CI check job
runs it as `pnpm --filter @keel-kit/copy run catalog-cost --runs 3 --budget`, so CI records the numbers on every
run in the job summary, and fails when the 500 keys add more than 100,000 instantiations. The package's own
`typecheck` script is the standard one. Times are recorded, never asserted; the instantiation count is the same
on every machine.

Measured with TypeScript 7.0.2 on Node 26.14.0, median of five runs, on a laptop:

| Keys | Types | Instantiations | Memory | Check time | Total time |
|---|---|---|---|---|---|
| 5 | 70,901 | 166,906 | 103 MB | 97 to 104 ms | 125 to 132 ms |
| 500 | 80,980 | 224,086 | 115 MB | 98 to 107 ms | 133 to 142 ms |

Times are the range over three such medians. The 500 keys add 10,079 types, 57,180 instantiations and about 12 MB;
the time they add is within run-to-run noise. Most of the baseline is the types of zod and the toolkit packages.

## Lessons

- A typed object per locale catches a missing translation at compile time; a parser of message strings at run
  time cannot. Type the arguments from the catalog's literal types and keep the syntax small enough for template
  literal types to read: `{name}`, a plural or select object, `<tag>` slots.
- Fallback chains hide untranslated keys. Serve one locale completely, negotiated once, and check completeness in
  a contract every namespace runs. Check every locale's key set, built-in translations too: a translation read
  from JSON or cast escapes the type check, and a check that walks only the keys it can parse misses it.
- Message arguments can arrive as data. Look up cases, arguments and keys as own properties, or a value named
  after an `Object.prototype` member reaches a function.
- A save started later can land earlier. Queue saves of a setting so the stored value is the latest pick.
- Words written by people (names, chat text) and words from the catalog travel as one `Label` type, so a
  component never takes a bare string and never translates data.
- Split rich slots before filling arguments; otherwise an argument can inject markup.
- One Intl formatter, fed an injected clock and an explicit time zone, gives the same output in tests on every
  machine; a formatter per component drifts.
- A stored locale choice arrives after the first render. Render at once, expose `ready`, and let a choice the
  person makes before the store answers win.

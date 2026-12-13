---
"@keel-kit/copy": minor
---

First release of copy: typed message catalogs per namespace, where placeholders, plural forms, select cases
and rich slots are checked at compile time; typed per-locale content; translation packs registered by
namespace id and checked when the runtime is created; explicit locale negotiation with no fallback chains;
`MessageRef` and `Label`; the `Formatter` seam with its one Intl implementation, `createFormatter`; a
`./react` provider with `useCopy`, `useLabel`, `useLocale` and `useFormatter`; and under `./testing` the
catalog, locale-store and formatter contracts with `memoryLocaleStore` and `fixedFormatter`.

`defineCopy` rejects a catalog declared without `as const`, and only `{name}` placeholders the runtime fills
take arguments. `CopyProvider` checks that every namespace serves `defaultLocale` on every render, keeps its
identities when `namespaces` and `packs` are written inline, and its optional props accept `undefined`.
Messages for a non-canonical locale tag name the canonical form.

The Formatter's `list` takes an optional style: `"and"` (the default) or `"unit"`, a list of facts read one after another (`LIST_STYLES`, `ListStyle`).

`isLabel` refuses a value with `data` and also `ns` or `key`, which a reader would show as data while dropping the
reference, and a blank `ns` or `key`.

`@types/react` is an optional peer beside `react`, because the declarations of `./react` import react's types and react ships none.

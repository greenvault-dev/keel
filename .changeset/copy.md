---
"@keel-kit/copy": minor
---

First release of copy: typed message catalogs per namespace, where placeholders, plural forms, select cases
and rich slots are checked at compile time; typed per-locale content; translation packs registered by
namespace id and checked when the runtime is created; explicit locale negotiation with no fallback chains;
`MessageRef` and `Label`; the `Formatter` seam with its one Intl implementation, `createFormatter`; a
`./react` provider with `useCopy`, `useLabel`, `useLocale` and `useFormatter`; and under `./testing` the
catalog, locale-store and formatter contracts with `memoryLocaleStore` and `fixedFormatter`.

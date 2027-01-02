# @keel-kit/copy

## 0.1.0

### Minor Changes

- f94b114: First release of copy: typed message catalogs per namespace, where placeholders, plural forms, select cases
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
- 5469af0: base: the root adds `stableStringify` (JSON.stringify with keys sorted at every depth), `encodeBase64url` and
  `decodeBase64url`, `escapeAttribute`, and the neutral name rules `isPlainName` and `isSafeRelativePath`; `./tar`
  refuses member paths by the same rule. `ensurePrivateDir` refuses a symbolic link or a directory another user
  owns as `not_owned` and never changes it, so it is safe in a shared folder such as `/tmp`.
  
  copy: `isLabel(value)`, a runtime shape check of a Label. event-log: the rules every store shares are exported
  (`takePage`, `checkPageLimits`, `checkProducer`, `isDuplicateBatch`) along with `checkWriteBody`, the body check
  of `planWrites` on its own. file-store: `createFileAtomicSync` creates a file only when none is there, whole or
  not at all, and compares document values through base's `stableStringify`. drive checks artifact names with
  base's `isPlainName`, with the same rule as before. jobs checks its backoff policies with base's
  `checkBackoffPolicy`. sqlite-kit reads node:sqlite's error code with base's `errorCode`.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0

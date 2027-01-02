# @keel-kit/file-store

## 0.1.0

### Minor Changes

- f94b114: First release of file-store: atomic file replacement behind the AtomicFs seam, with private modes by default
  and failures returned per step; versioned JSON documents validated by zod, upgraded by stored version,
  serialized within a process, compare-and-swapped across processes under a `@keel-kit/file-lock` lock and
  quarantined when corrupt; crash-tolerant NDJSON line files in `./ndjson`, whose reader ends with a
  `read_failed` event instead of rejecting; and the AtomicFs contract with the crash-injecting `faultyFs` in
  `./testing`. A `conflict` names the cas lock's holder when the lock was held, as file-lock's `LockHolderInfo` without the token that would release it; an upgrade chain with a gap is
  refused when the document is built; a failed append cuts the file back to its size before the append;
  `appendLines` takes interfaces and optional fields through `JsonCompatible<T>` and refuses NaN and the
  infinities as bugs; `appendLines` and `truncateAt` reject a bad argument instead of throwing; a `malformed` line carries its
  `end`; and `nodeAtomicFs` reports a file in the way of a directory as `ENOTDIR`.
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
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/file-lock@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0

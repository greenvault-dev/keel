# @keel-kit/event-log

## 0.1.0

### Minor Changes

- 5469af0: Add `Sink.apply(ops, o?)`: lands ready-made ops (writes, removes included, and publishes) with the same
  `beforeWrite` hooks and publish order as `write`, which now is `apply` of the routed ops, so a handler that
  receives batches from another process writes through the sink. A batch of publishes only, with a producer,
  lands as an empty write that takes no seq but records the producer's batch, and its publishes wait for it, so
  a retry is `duplicate` and publishes nothing. The store contract now requires that an empty producer batch is
  recorded. Deep equality of bodies comes from `@keel-kit/base`'s `jsonEqual`.
- f94b114: First release of event-log: the sequenced per-scope log contract with dense seqs and epochs, collapsed reads
  and windows, the in-process hub that fans writes and ephemerals out to subscribers without gaps and tells a
  slow subscriber (`dropped`) from a failing one (`failed`), createSink
  with routing and beforeWrite hooks, versioned event-type registries with parseStoredBody, the pure client
  reader in ./reader, LogRow, LogFeed and changesToRows in ./feed, and the reader, store, hub and feed
  contracts with the memory store, wakeups and feed fakes under ./testing.
  Every store refuses the same names, body strings and bounds with InvariantError: scopes, keys and producer
  ids are non-empty, at most MAX_NAME_BYTES in UTF-8 and free of U+0000 and lone surrogates, body strings are
  free of both, and read, window and prune bounds are whole or finite. The rules are exported (checkName,
  checkScope, checkBodyText, checkWhole, checkFinite, checkWrites), memoryLogStore applies them, and the store
  contract checks them.
  
  New `isStorableText`, `nameProblem` (checkName's rule without the throw) and `unstorableTextAt` (the path of the first string or property name no store keeps), so a wire can refuse with the store's own rule.
  The hub contract checks that a hub behind its store fans out the collapsed re-read, so a keyed revision
  superseded before it is never framed and live subscribers agree on each key's latest value, not on the seqs
  they saw.
  
  `LogRow` carries `kind` (`entry` or `delta`) and a keyed row's `key`, `rev` and `field`, filled by `changesToRows`, so a consumer tells a whole value that replaces from a suffix that appends. `LogFeedHandlers.onReset` receives a `FeedReset` naming what the rows after it restate (`replay: "full" | "none"`). `memoryLogFeed` holds the rows pushed since the last reset for a late subscriber, as a real feed does, and `reset` takes the `FeedReset` to send; `logFeedContract` checks both.
- 384e86d: Pair devices through auth sessions, record and send mail with explicit delivery uncertainty, enqueue scoped jobs in caller transactions and persist event logs in local files. Auth exposes reusable revisioned records and imported bearer validation. Event-log shares its index between the memory and file stores.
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

- 3ca28cd: `TypedBody` is a type alias, so that a feed from `createLogFeed` fits `createChatStore` without a type argument.
- 2183668: Exercise full and no-replay resets in the shared feed contract, including what late subscribers receive.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

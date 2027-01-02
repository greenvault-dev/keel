# @keel-kit/base

## 0.1.0

### Minor Changes

- f94b114: Add `errorCode(thrown)` to the root: the one way to read the string code of a thrown platform error, such as
  `"ENOENT"`, giving `undefined` for anything else and never throwing. `./paths` exports `pathErrno(thrown)`,
  which maps that code onto the closed `PathErrno` set that `ensurePrivateDir` reports. Add
  `./testing/rate-limiter` with `fakeRateLimiter`: the real `memoryRateLimiter` on a fake clock, held to
  `rateLimiterContract`, so every declared seam now has its `./testing/<seam>` entry.
- 5469af0: base: export `checkBackoffPolicy` and `jsonEqual` (deep JSON equality that ignores key order) from the root,
  add `keySegment` (any key as one safe file-name segment, distinct even where case is ignored) to `./paths` and
  `isPlainName` to the neutral root, add `./tar` with `readTar`, a streaming tar reader for ustar, pax and GNU long names that keeps
  entry type and mode and refuses hostile archives as typed failures, and add `./testing/tar` with the fixture
  writer. drive checks session names with base's `isPlainName`, with the same rule as before. `./tar` names no DOM-only
  type, so a Node program compiling base from source type-checks without the DOM lib.
  
  `systemClock` is now itself a Clock as well as a function: passing it uncalled, like `systemIds`, works
  instead of failing later with `clock.now is not a function`. `systemClock()` and `systemClock({ unref: true })`
  behave as before; the new `SystemClock` type names its shape.
  
  `./tar`'s `unsafe_path` always names the member as written in `path`; when a link's target is refused, the
  new `target` holds it and the message says it is a link target.
  
  `./paths` exports `ignoredPathVariables`, the variables keelPaths reads that are set but ignored because they are
  not absolute; keel-pin warns from it instead of keeping its own list.
- 0279e78: First release of base: the injected primitives every keel package takes instead of globals. Clock,
  every, Random, IdSource, BackoffPolicy with backoffDelay (maxAttempts counts every call, the first
  included), retry (a Result-returning call under a BackoffPolicy, with a per-failure hook that may stop
  or set the next delay), KeyedLane, Limiter, the RateLimiter seam with memoryRateLimiter and
  waitForSlot, sleep and withTimeout, the fetch, WebSocket and EventSource seams with systemWebSocket
  (the platform WebSocket, ending a connection that fails before it opens with error and one close 1006
  on every supported Node), `./pool` ResourcePool, `./paths` keelPaths, and under `./testing` the seam
  contracts, the rate limiter's included, and the only fakes of these seams, each held to the same
  contract as the real thing.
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
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0

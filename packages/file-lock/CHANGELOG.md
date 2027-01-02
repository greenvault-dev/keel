# @keel-kit/file-lock

## 0.1.0

### Minor Changes

- 5469af0: Add `releaseByToken(path, token, o?)`: releases a lock from its recorded path and token without holding its
  `LockHandle`, for a process that tears down what another process claimed. It runs the handle's own release
  inside the reclaim mutex, so it removes the lock only while the record carries that token and never one
  another holder has taken since. It returns `released`, `deferred` (the mutex stayed busy, so the record was
  emptied and the lock ages out) or `gone`, and `contended` or `unusable` as typed failures; it is synchronous
  and never throws for a file-system condition. `fileLockContract` holds every implementation to it.
- f94b114: First release of file-lock, keel's one cross-process lock. A lock is a `mkdir` directory with a 0600 holder
  record; staleness is judged by pid evidence or by progress (a heartbeat on the record's mtime) through one
  precedence table that also reclaims a previous life of the same pid by instanceId and keeps a lock held while a
  recorded child lives. `tryAcquire` and `acquire` return typed `contended`, `unusable` (with errno) and
  `aborted` failures and never throw for a file-system condition; release goes by token. `acquire` takes
  `order: "arrival"` to serve waiters first come, first served. A `contended` failure
  and `onWait` name the holder as `LockHolderInfo`, without the token that alone releases the lock, so a refusal
  can be logged as it is. A label is recorded through `lockLabel` (one line, a URL as `[url]`, credentials
  redacted; a `;` that ends a URL's word stays, so `curl https://a.example; sleep 1` reads `curl [url]; sleep 1`) instead of being refused. `./testing` ships
  `fileLockContract` and `probeContract`, and `./testing/probe` the fake probe.

### Patch Changes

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

---
"@keel-kit/file-lock": minor
---

First release of file-lock, keel's one cross-process lock. A lock is a `mkdir` directory with a 0600 holder
record; staleness is judged by pid evidence or by progress (a heartbeat on the record's mtime) through one
precedence table that also reclaims a previous life of the same pid by instanceId and keeps a lock held while a
recorded child lives. `tryAcquire` and `acquire` return typed `contended`, `unusable` (with errno) and
`aborted` failures and never throw for a file-system condition; release goes by token. `acquire` takes
`order: "arrival"` to serve waiters first come, first served. A `contended` failure
and `onWait` name the holder as `LockHolderInfo`, without the token that alone releases the lock, so a refusal
can be logged as it is. A label is recorded through `lockLabel` (one line, a URL as `[url]`, credentials
redacted; a `;` that ends a URL's word stays, so `curl https://a.example; sleep 1` reads `curl [url]; sleep 1`) instead of being refused. `./testing` ships
`fileLockContract` and `probeContract`, and `./testing/probe` the fake probe.

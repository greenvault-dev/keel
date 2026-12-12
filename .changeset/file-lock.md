---
"@keel-kit/file-lock": minor
---

First release of file-lock, keel's one cross-process lock. A lock is a `mkdir` directory with a 0600 holder
record; staleness is judged by pid evidence or by progress (a heartbeat on the record's mtime) through one
precedence table that also reclaims a previous life of the same pid by instanceId and keeps a lock held while a
recorded child lives. `tryAcquire` and `acquire` return typed `contended`, `unusable` (with errno) and
`aborted` failures and never throw for a file-system condition; release goes by token. `./testing` ships
`fileLockContract` and `probeContract`, and `./testing/probe` the fake probe.

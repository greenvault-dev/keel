---
"@keel-kit/file-lock": minor
---

Add `releaseByToken(path, token, o?)`: releases a lock from its recorded path and token without holding its
`LockHandle`, for a process that tears down what another process claimed. It runs the handle's own release
inside the reclaim mutex, so it removes the lock only while the record carries that token and never one
another holder has taken since. It returns `released`, `deferred` (the mutex stayed busy, so the record was
emptied and the lock ages out) or `gone`, and `contended` or `unusable` as typed failures; it is synchronous
and never throws for a file-system condition. `fileLockContract` holds every implementation to it.

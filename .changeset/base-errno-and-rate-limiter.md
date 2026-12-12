---
"@keel-kit/base": minor
---

Add `errorCode(thrown)` to the root: the one way to read the string code of a thrown platform error, such as
`"ENOENT"`, giving `undefined` for anything else and never throwing. `./paths` exports `pathErrno(thrown)`,
which maps that code onto the closed `PathErrno` set that `ensurePrivateDir` reports. Add
`./testing/rate-limiter` with `fakeRateLimiter`: the real `memoryRateLimiter` on a fake clock, held to
`rateLimiterContract`, so every declared seam now has its `./testing/<seam>` entry.

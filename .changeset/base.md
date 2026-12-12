---
"@keel-kit/base": minor
---

First release of base: the injected primitives every keel package takes instead of globals. Clock,
every, Random, IdSource, BackoffPolicy with backoffDelay (maxAttempts counts every call, the first
included), retry (a Result-returning call under a BackoffPolicy, with a per-failure hook that may stop
or set the next delay), KeyedLane, Limiter, the RateLimiter seam with memoryRateLimiter and
waitForSlot, sleep and withTimeout, the fetch, WebSocket and EventSource seams with systemWebSocket
(the platform WebSocket, ending a connection that fails before it opens with error and one close 1006
on every supported Node), `./pool` ResourcePool, `./paths` keelPaths, and under `./testing` the seam
contracts, the rate limiter's included, and the only fakes of these seams, each held to the same
contract as the real thing.

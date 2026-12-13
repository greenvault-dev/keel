---
"@keel-kit/lifecycle": minor
---

First release of lifecycle: health and readiness over registered components (not_configured, ok, failed; gating and non-gating), the five shutdown phases after a readiness drain delay and under a deadline, `Lifecycle.every` for periodic tasks that stop first and never overlap, signal handling through the `process` seam (the first signal starts the shutdown, later ones are ignored), the build identity in `./build`, health routes in `./hono`, `processSurface` and a phase-bound `serve` in `./node`, and the lifecycle and process kits under `./testing` with `fakeProcess` at `./testing/process`.

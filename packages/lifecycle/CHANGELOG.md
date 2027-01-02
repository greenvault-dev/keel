# @keel-kit/lifecycle

## 0.1.0

### Minor Changes

- 5469af0: First release of lifecycle: health and readiness over registered components (not_configured, ok, failed; gating and non-gating), the five shutdown phases after a readiness drain delay and under a deadline, `Lifecycle.every` for periodic tasks that stop first and never overlap, signal handling through the `process` seam (the first signal starts the shutdown, later ones are ignored), the build identity in `./build`, health routes in `./hono`, `processSurface` and a phase-bound `serve` in `./node`, and the lifecycle and process kits under `./testing` with `fakeProcess` at `./testing/process`. A component turning failed is logged at warn and its recovery at info; a repeated failure stays at debug. `Lifecycle.deadlineMs` reads the configured deadline back; `serve`'s default close grace is at most half of it, and a `closeGraceMs` at or above it is logged as `lifecycle.close_grace_exceeds_deadline`. `lifecycle.deadline_exceeded` and the `deadline_exceeded` failure message name the periodic task runs still going, and the message says that the phases after `unready`, flush included, did not run. `buildInfo` refuses a mode outside `RUNTIME_MODES`.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [68a0f80]
  - @keel-kit/base@0.1.0
  - @keel-kit/env@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

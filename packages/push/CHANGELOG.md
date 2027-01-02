# @keel-kit/push

## 0.1.0

### Minor Changes

- 5469af0: First release of push: the neutral Web Push payload schema, subscription parsing limited to known push services, the presence-report schema and the `pushEnv` fragment at the root; VAPID key resolution, the web-push transport with result classification under a deadline, the notifier with presence suppression and the digest in `./server`; durable delivery steps in `./durable`, with claim-scoped endings and permanent refusals dropped without a retry; and the contracts and fakes of its five seams (subscription store, presence, push transport, push job store, key file) and a fake web-push library under `./testing`. The key-file seam is generic in its write failure, so `./testing` stays platform-neutral and needs no file-store; `./testing/key-file` and `./server` fail with file-store's `FileFailure`. The notifier bounds its Presence lookup (`presenceTimeoutMs`, default 2 s) and sends when Presence stalls, as when it fails. Every transport refuses, with a permanent 400 before the wire, a payload the worker's `pushPayloadSchema` would refuse; `payloadProblem` names why. `webPushLib` answers on the push service's status line instead of waiting for the response body. The digest hands `deliver` the group's key and messages beside the payload and logs a render failure as `push.digest_render_failed`. A job store's `claim` answers `"unknown"` for an id it does not hold and `sent` and `failed` answer whether they applied, so durable delivery reports `unknown_job` for an unknown id and `duplicate`, not an unpersisted `retry`, when its lease was lost. An `ephemeral` VAPID source is logged as a warning, and `vapidComponent` reports the source as a lifecycle health component. The `vapidSettings` problem messages use the prefixed variable names, and the root exports the `KeyFileSeam` and `KeyPair` types.
  
  `vapidComponent` returns lifecycle's `Component` type rather than a copy of its shape; `@keel-kit/lifecycle` is an optional peer for `./server`.
  
  A TLS certificate node refuses is its own failure kind, `certificate`, with node's code, and is not retryable, so durable delivery drops it as `refused` instead of retrying it; `network` failures carry node's code too, and `push.send_failed` logs it. A retryable refusal carries the push service's `Retry-After` as `retryAfterMs`, the notifier reports the longest one, and durable delivery never schedules the next attempt sooner. The notifier bounds every SubscriptionStore call with `storeTimeoutMs` (default 5 s): a list that fails or stalls ends the send with `storeFailed` instead of hanging or rejecting, and durable delivery retries it. `NotifyOutcome` counts the owner's `devices`, and durable delivery finishes a push nobody could receive as `no_devices` rather than `sent`. The digest's failure logs name the group. The README gives a Postgres sketch for both stores.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 2183668: Clarify which subscription key properties the parser checks and how payload validation differs between sender and worker.
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [68a0f80]
  - @keel-kit/http-guard@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/env@0.1.0
  - @keel-kit/file-store@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/lifecycle@0.1.0
  - @keel-kit/log@0.1.0

---
"@keel-kit/push": minor
---

First release of push: the neutral Web Push payload schema, subscription parsing limited to known push services, the presence-report schema and the `pushEnv` fragment at the root; VAPID key resolution, the web-push transport with result classification under a deadline, the notifier with presence suppression and the digest in `./server`; durable delivery steps in `./durable`, with claim-scoped endings and permanent refusals dropped without a retry; and the contracts and fakes of its five seams (subscription store, presence, push transport, push job store, key file) and a fake web-push library under `./testing`. The key-file seam is generic in its write failure, so `./testing` stays platform-neutral and needs no file-store; `./testing/key-file` and `./server` fail with file-store's `FileFailure`.

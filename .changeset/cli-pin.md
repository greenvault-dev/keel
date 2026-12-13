---
"@keel-kit/cli-pin": minor
---

First release of cli-pin: install, verify, resolve and prune exactly one pinned agent CLI version per backend pin file. The pin schema, `resolvePinned` (synchronous, every file hashed), `ensurePinned` and `installPinned` (integrity checked before extraction, every file hashed while written, stage-and-rename under an install lock kept under state, `force` quarantines a mismatch), `verifyArtifacts`, `planPrune` and `prunePins`, `hashRelease` for pin bumps, and the `keel-pin` bin for image builds. Installs and release hashes take a `signal` and end a stalled download; a tarball is bounded by the pin's `tarballSize`; the registry and tarball are https or loopback http; install folders are `0755` whatever the umask; every spelling of one cache root shares one install lock. Loopback is http-guard's `isLoopbackHost` for a connection by name (127.0.0.0/8, `::1` and `localhost` itself), and paths are checked with base's `isSafeRelativePath`.

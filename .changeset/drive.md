---
"@keel-kit/drive": minor
---

First release of drive, the interaction contract shared by every target: the `Driver` interface with one verb set and a capabilities switch, the locator, point and condition grammars with canonical formatting that refuses values with no written form, the closed upper-case error codes with their exit codes and owner reasons, the `pollUntil` wait loop with its timeout message, the redacted JSON envelope, the scratch policy and machine config reader under `./node`, and `driverContract` with `FakeDriver` under `./testing`.

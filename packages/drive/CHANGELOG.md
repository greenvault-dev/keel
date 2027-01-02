# @keel-kit/drive

## 0.1.0

### Minor Changes

- f94b114: First release of drive, the interaction contract shared by every target: the `Driver` interface with one verb set and a capabilities switch, the locator, point and condition grammars with canonical formatting that refuses values with no written form, the closed upper-case error codes with their exit codes and owner reasons, the `pollUntil` wait loop with its timeout message, the redacted JSON envelope, the scratch policy and machine config reader under `./node`, and `driverContract` with `FakeDriver` under `./testing`.
  
  `notStopped(report)` lists the failed and kept items of a `TeardownReport`, since `complete` stays true for a
  kept item.
- 7567f84: Add leased physical iOS sessions, persistent WebDriverAgent control, CoreDevice operations and signed measurement harness commands. Share command selection and caller identity, and guard long-running process groups against owner loss.
- 384e86d: Drive shared iOS Simulator sessions with direct WebKit inspection, calibrated touch input and software keyboard controls. Share artifact destination and output validation between iOS adapters.

### Patch Changes

- 5469af0: base: export `checkBackoffPolicy` and `jsonEqual` (deep JSON equality that ignores key order) from the root,
  add `keySegment` (any key as one safe file-name segment, distinct even where case is ignored) to `./paths` and
  `isPlainName` to the neutral root, add `./tar` with `readTar`, a streaming tar reader for ustar, pax and GNU long names that keeps
  entry type and mode and refuses hostile archives as typed failures, and add `./testing/tar` with the fixture
  writer. drive checks session names with base's `isPlainName`, with the same rule as before. `./tar` names no DOM-only
  type, so a Node program compiling base from source type-checks without the DOM lib.
  
  `systemClock` is now itself a Clock as well as a function: passing it uncalled, like `systemIds`, works
  instead of failing later with `clock.now is not a function`. `systemClock()` and `systemClock({ unref: true })`
  behave as before; the new `SystemClock` type names its shape.
  
  `./tar`'s `unsafe_path` always names the member as written in `path`; when a link's target is refused, the
  new `target` holds it and the message says it is a link target.
  
  `./paths` exports `ignoredPathVariables`, the variables keelPaths reads that are set but ignored because they are
  not absolute; keel-pin warns from it instead of keeping its own list.
- cda4090: Add npm keywords and describe the published package in the README.
- 5469af0: base: the root adds `stableStringify` (JSON.stringify with keys sorted at every depth), `encodeBase64url` and
  `decodeBase64url`, `escapeAttribute`, and the neutral name rules `isPlainName` and `isSafeRelativePath`; `./tar`
  refuses member paths by the same rule. `ensurePrivateDir` refuses a symbolic link or a directory another user
  owns as `not_owned` and never changes it, so it is safe in a shared folder such as `/tmp`.
  
  copy: `isLabel(value)`, a runtime shape check of a Label. event-log: the rules every store shares are exported
  (`takePage`, `checkPageLimits`, `checkProducer`, `isDuplicateBatch`) along with `checkWriteBody`, the body check
  of `planWrites` on its own. file-store: `createFileAtomicSync` creates a file only when none is there, whole or
  not at all, and compares document values through base's `stableStringify`. drive checks artifact names with
  base's `isPlainName`, with the same rule as before. jobs checks its backoff policies with base's
  `checkBackoffPolicy`. sqlite-kit reads node:sqlite's error code with base's `errorCode`.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

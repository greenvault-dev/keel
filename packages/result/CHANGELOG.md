# @keel-kit/result

## 0.1.0

### Minor Changes

- a221445: First release of the foundation packages. contract-kit is the one conformance-kit form: a contract of
  named cases, run against any implementation under Vitest or node:test. result is the error model:
  `Result`, failure sets declared once with zod payloads, a wire form that never carries a cause,
  `InvariantError` for bugs, and `./http` `ErrorBody` as the one HTTP error envelope. `./invariant` exports
  `InvariantError`, `isInvariantError`, `invariant` and `assertNever` without importing zod, for packages whose
  code must not load it. `Failures.make(kind, message, data?, cause?)` throws an `InvariantError` for an
  undeclared kind, a message that is not a string or data that is not an object, so a call from plain
  JavaScript with the payload in the message's place fails at the call instead of building a failure every
  wire schema rejects.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- f38e2bf: Package manifests name the publisher and the repository; `keel.json` in dev-config owns both.
- 5469af0: `toWire` reads each payload field through its declared schema, so a nested key the schema does not declare
  stays in memory instead of reaching the wire.

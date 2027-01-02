# @keel-kit/log

## 0.1.0

### Minor Changes

- 0279e78: First release of log: the one Logger seam with `noopLogger`, `./redact` as the only redaction in keel
  (exact values and field names, credential shapes including fine-grained GitHub, npm and Slack tokens, URLs,
  headers and errors), a `./pino` adapter with request and job context whose level, time, service, commit and
  event cannot be overridden by a field, and whose `time` comes from an optional `clock: { now(): number }`
  (the system clock without one), and the logger contract with `memoryLogger` under `./testing`.
  An error's `cause` and an `AggregateError`'s `errors` are serialised and redacted, five levels deep. Values
  JSON would lose (bigint, `NaN`, `undefined`, `Map`, `Set`, `Headers` and their kin) have one defined form, so
  the adapter and the fake write the same line. `@keel-kit/contract-kit` is an optional peer, needed only for
  `./testing`.
  `./json` has `createJsonLogger`, which writes the same JSON line as `./pino` with no dependency (to
  `console.log` by default), and `./context` holds `withLogContext` and `logContext` without pino; `./pino`
  re-exports them.
  
  `./redact` exports `isSecretName`, the default rule for secret field names, for callers that hide a named value
  outside a record (a command-line flag).

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
  - @keel-kit/contract-kit@0.1.0

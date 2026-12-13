---
"@keel-kit/base": minor
"@keel-kit/copy": minor
"@keel-kit/event-log": minor
"@keel-kit/file-store": minor
"@keel-kit/drive": patch
"@keel-kit/jobs": patch
"@keel-kit/sqlite-kit": patch
---

base: the root adds `stableStringify` (JSON.stringify with keys sorted at every depth), `encodeBase64url` and
`decodeBase64url`, `escapeAttribute`, and the neutral name rules `isPlainName` and `isSafeRelativePath`; `./tar`
refuses member paths by the same rule. `ensurePrivateDir` refuses a symbolic link or a directory another user
owns as `not_owned` and never changes it, so it is safe in a shared folder such as `/tmp`.

copy: `isLabel(value)`, a runtime shape check of a Label. event-log: the rules every store shares are exported
(`takePage`, `checkPageLimits`, `checkProducer`, `isDuplicateBatch`) along with `checkWriteBody`, the body check
of `planWrites` on its own. file-store: `createFileAtomicSync` creates a file only when none is there, whole or
not at all, and compares document values through base's `stableStringify`. drive checks artifact names with
base's `isPlainName`, with the same rule as before. jobs checks its backoff policies with base's
`checkBackoffPolicy`. sqlite-kit reads node:sqlite's error code with base's `errorCode`.

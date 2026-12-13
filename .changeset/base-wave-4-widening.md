---
"@keel-kit/base": minor
"@keel-kit/drive": patch
---

base: export `checkBackoffPolicy` and `jsonEqual` (deep JSON equality that ignores key order) from the root,
add `keySegment` (any key as one safe file-name segment, distinct even where case is ignored) to `./paths` and
`isPlainName` to the neutral root, add `./tar` with `readTar`, a streaming tar reader for ustar, pax and GNU long names that keeps
entry type and mode and refuses hostile archives as typed failures, and add `./testing/tar` with the fixture
writer. drive checks session names with base's `isPlainName`, with the same rule as before. `./tar` names no DOM-only
type, so a Node program compiling base from source type-checks without the DOM lib.

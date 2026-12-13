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

`systemClock` is now itself a Clock as well as a function: passing it uncalled, like `systemIds`, works
instead of failing later with `clock.now is not a function`. `systemClock()` and `systemClock({ unref: true })`
behave as before; the new `SystemClock` type names its shape.

`./tar`'s `unsafe_path` always names the member as written in `path`; when a link's target is refused, the
new `target` holds it and the message says it is a link target.

`./paths` exports `ignoredPathVariables`, the variables keelPaths reads that are set but ignored because they are
not absolute; keel-pin warns from it instead of keeping its own list.

---
"@keel-kit/file-store": minor
---

First release of file-store: atomic file replacement behind the AtomicFs seam, with private modes by default
and failures returned per step; versioned JSON documents validated by zod, upgraded by stored version,
serialized within a process, compare-and-swapped across processes under a `@keel-kit/file-lock` lock and
quarantined when corrupt; crash-tolerant NDJSON line files in `./ndjson`, whose reader ends with a
`read_failed` event instead of rejecting; and the AtomicFs contract with the crash-injecting `faultyFs` in
`./testing`. A `conflict` names the cas lock's holder when the lock was held, as file-lock's `LockHolderInfo` without the token that would release it; an upgrade chain with a gap is
refused when the document is built; a failed append cuts the file back to its size before the append;
`appendLines` takes interfaces and optional fields through `JsonCompatible<T>` and refuses NaN and the
infinities as bugs; `appendLines` and `truncateAt` reject a bad argument instead of throwing; a `malformed` line carries its
`end`; and `nodeAtomicFs` reports a file in the way of a directory as `ENOTDIR`.

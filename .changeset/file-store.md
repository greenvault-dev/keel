---
"@keel-kit/file-store": minor
---

First release of file-store: atomic file replacement behind the AtomicFs seam, with private modes by default
and failures returned per step; versioned JSON documents validated by zod, upgraded by stored version,
serialized within a process, compare-and-swapped across processes under a `@keel-kit/file-lock` lock and
quarantined when corrupt; crash-tolerant NDJSON line files in `./ndjson`, whose reader ends with a
`read_failed` event instead of rejecting; and the AtomicFs contract with the crash-injecting `faultyFs` in
`./testing`.

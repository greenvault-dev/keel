---
"@keel-kit/file-store": minor
---

First release of file-store: atomic file replacement behind the AtomicFs seam, with private modes by default
and failures returned per step; versioned JSON documents validated by zod, upgraded by stored version,
serialized within a process, compare-and-swapped across processes and quarantined when corrupt; crash-tolerant
NDJSON line files in `./ndjson`; and the AtomicFs contract with the crash-injecting `faultyFs` in `./testing`.

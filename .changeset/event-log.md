---
"@keel-kit/event-log": minor
---

First release of event-log: the sequenced per-scope log contract with dense seqs and epochs, collapsed reads
and windows, the in-process hub that fans writes and ephemerals out to subscribers without gaps and tells a
slow subscriber (`dropped`) from a failing one (`failed`), createSink
with routing and beforeWrite hooks, versioned event-type registries with parseStoredBody, the pure client
reader in ./reader, LogRow, LogFeed and changesToRows in ./feed, and the reader, store, hub and feed
contracts with the memory store, wakeups and feed fakes under ./testing.

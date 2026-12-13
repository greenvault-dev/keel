---
"@keel-kit/event-log": minor
---

First release of event-log: the sequenced per-scope log contract with dense seqs and epochs, collapsed reads
and windows, the in-process hub that fans writes and ephemerals out to subscribers without gaps and tells a
slow subscriber (`dropped`) from a failing one (`failed`), createSink
with routing and beforeWrite hooks, versioned event-type registries with parseStoredBody, the pure client
reader in ./reader, LogRow, LogFeed and changesToRows in ./feed, and the reader, store, hub and feed
contracts with the memory store, wakeups and feed fakes under ./testing.
Every store refuses the same names, body strings and bounds with InvariantError: scopes, keys and producer
ids are non-empty, at most MAX_NAME_BYTES in UTF-8 and free of U+0000 and lone surrogates, body strings are
free of both, and read, window and prune bounds are whole or finite. The rules are exported (checkName,
checkScope, checkBodyText, checkWhole, checkFinite, checkWrites), memoryLogStore applies them, and the store
contract checks them.

New `isStorableText`, `nameProblem` (checkName's rule without the throw) and `unstorableTextAt` (the path of the first string or property name no store keeps), so a wire can refuse with the store's own rule.
The hub contract checks that a hub behind its store fans out the collapsed re-read, so a keyed revision
superseded before it is never framed and live subscribers agree on each key's latest value, not on the seqs
they saw.

`LogRow` carries `kind` (`entry` or `delta`) and a keyed row's `key`, `rev` and `field`, filled by `changesToRows`, so a consumer tells a whole value that replaces from a suffix that appends. `LogFeedHandlers.onReset` receives a `FeedReset` naming what the rows after it restate (`replay: "full" | "none"`). `memoryLogFeed` holds the rows pushed since the last reset for a late subscriber, as a real feed does, and `reset` takes the `FeedReset` to send; `logFeedContract` checks both.

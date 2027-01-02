# @keel-kit/log-stream

## 0.1.0

### Minor Changes

- 5469af0: First release of log-stream:
  
  - the versioned event-log wire with its schemas and `StreamFailures`, whose refusals answer through
    http-guard's error catalog;
  - in `./server`, the serve loop over SSE and multiplexed WebSocket subscriptions, with resumption from a
    cursor, resets that give their reason, wire negotiation, keep-alive, revalidation and a write timeout;
  - in `./client`, `follow` and `createLogFeed`, which run event-log's reader with backoff, ending with
    `unauthorized` (refresh the credentials and follow again) apart from `forbidden`;
  - in `./ingest`, numbered push batches from another process, backing off further on each round a failing
    server spends, and the handler that lands each one once, with the producer bound to its caller and every
    write checked before anything lands: its type, event-log's writer rules, and text and names every log store
    can hold, so a batch no store can take is refused with 400 rather than retried;
  - `transportContract` and `followContract` under `./testing`, and the in-process `memoryTransport` under
    `./testing/transport`.
  
  The ingest wire's name and text rules are now event-log's own (`nameProblem`, `unstorableTextAt`, `MAX_NAME_BYTES`), not a copy.
  
  The ingest handler reads, parses and checks its batch with http-guard's `readJson`, so the invalid_body field path has one owner.
  
  A scope no log store can hold (empty, over 1024 bytes in UTF-8, or holding U+0000 or a lone surrogate) is refused as the caller's before authorize runs: 400 `bad_scope` on SSE and ingest, and closed `bad_scope` on WebSocket and `serveScope`, a final close reason for `follow`. It was answered 503, so pushers and followers retried it as an outage. `createPusher` throws InvariantError for such a scope or producerId.
  
  A batch whose first POST is answered `duplicate`, because another pusher already used the producerId, is reported through `onDropped` as `duplicate` instead of being lost silently.
  
  A stream whose reader stalls past the write timeout is aborted rather than closed (`ServeSink.abort`), so the SSE body errors and the server drops the connection instead of holding it until the reader drains.
  
  `follow` reports the first `connecting` phase through `onPhase`.
  
  `createLogFeed` gives a late subscriber the rows delivered since the last reset before what follows, so every subscriber sees the same rows and can rebuild a reply that was streaming when it joined; it received only what followed, a fragment without its base. It holds up to `maxHeldRows` rows (default 10,000); past that a late subscriber starts the follower over and every subscriber gets `onReset`. A new follower started while subscribers remain (after a final close) resets them first, instead of replaying rows they already hold.
  
  `ingestResponse` takes `checkBody`, the app's own schema check of every pushed body, writes and ephemerals, answered as 400 `invalid_body` with the field inside the body. A refused type now says why, and a refusal of text no store can hold, or of a name, says so instead of "the body is not an ingest batch".
  
  `log_stream.ingest_retry_spent` names why the retries were spent (`kind`, and the HTTP `status` when one answered), so a 403 that will not pass by itself reads apart from an outage.
  
  `createLogFeed` passes a server reset's replay on as `onReset({ replay })`, so a view on the feed reloads its window after a reset that replays nothing, and its rows carry event-log's `kind`, key, rev and field.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [3ca28cd]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [2183668]
- Updated dependencies [a221445]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [384e86d]
- Updated dependencies [5469af0]
  - @keel-kit/http-guard@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/event-log@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

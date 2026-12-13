---
"@keel-kit/log-stream": minor
---

First release of log-stream:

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

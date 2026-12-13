---
"@keel-kit/log-stream": minor
---

First release of log-stream:

- the versioned event-log wire with its schemas and `StreamFailures`, whose refusals answer through
  http-guard's error catalog;
- in `./server`, the serve loop over SSE and multiplexed WebSocket subscriptions, with resumption from a
  cursor, resets that give their reason, wire negotiation, keep-alive, revalidation and a write timeout;
- in `./client`, `follow` and `createLogFeed`, which run event-log's reader with backoff;
- in `./ingest`, numbered push batches from another process and the handler that lands each one once, with
  the producer bound to its caller and every write's type checked before anything lands;
- `transportContract` and `followContract` under `./testing`, and the in-process `memoryTransport` under
  `./testing/transport`.

# @keel-kit/log-stream

## Purpose

Carries an event-log to other processes and to clients. It defines the wire, serves a scope over Server-Sent Events or WebSocket with resumption from a cursor, follows a scope from the client with backoff and feeds rows to the chat fold, and ingests batches written by another process. Every subpath runs on any platform: it uses only `Request`, `Response` and web streams.

## Install

```sh
pnpm add @keel-kit/log-stream
```

Peers: `@keel-kit/event-log`, `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log` and `zod`; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/log-stream` | neutral | The wire: WIRE_VERSION, reset and close reasons, ServerMessage, ClientMessage and their schemas, StreamFailures |
| `@keel-kit/log-stream/server` | neutral | serveScope, sseResponse, createWsSubscriptions |
| `@keel-kit/log-stream/client` | neutral | LogTransport, sseTransport, wsTransport, follow, minCursor, createLogFeed |
| `@keel-kit/log-stream/ingest` | neutral | createPusher, ingestResponse: cross-process ingest |
| `@keel-kit/log-stream/testing` | neutral | transportContract, describeTransportConformance |
| `@keel-kit/log-stream/testing/transport` | neutral | the in-process fake transport |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

- **LogTransport** (`transport`): how a client follows a scope. sseTransport and wsTransport are the real ones; the fake at `./testing/transport` passes messages in process.
- WebSocketLike, FetchLike, Authorize and revalidate, Clock, Random, IdSource and `logger?` are passed in.

## Testing

`transportContract` runs the same cases on SSE and WebSocket over a memory store and base's fake clock.

## Lessons

- A stream that cannot resume from a cursor loses rows on every reconnect; resumption is part of the wire, not an add-on.

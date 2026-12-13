# @keel-kit/log-stream

## Purpose

Carries an event-log to other processes and to clients. It defines a closed, versioned wire; serves a scope
over Server-Sent Events or multiplexed WebSocket subscriptions with resumption from a cursor; follows a scope
from the client through event-log's reader with backoff and feeds rows to a client fold; and ingests numbered
batches written by another process. Every subpath runs on any platform: it uses only `Request`, `Response`,
web streams, `TextEncoder` and `AbortController`, and takes fetch and sockets as seams.

## Install

```sh
pnpm add @keel-kit/log-stream @keel-kit/event-log @keel-kit/http-guard @keel-kit/env @keel-kit/base @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contract in @keel-kit/log-stream/testing
```

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/log-stream` | neutral | the wire: versions, reset and close reasons, messages and their schemas, `StreamFailures` |
| `@keel-kit/log-stream/server` | neutral | `serveScope`, `sseResponse`, `createWsSubscriptions` |
| `@keel-kit/log-stream/client` | neutral | `LogTransport`, `sseTransport`, `wsTransport`, `follow`, `minCursor`, `createLogFeed` |
| `@keel-kit/log-stream/ingest` | neutral | `createPusher`, `ingestResponse` |
| `@keel-kit/log-stream/testing` | neutral | `transportContract`, `followContract` and their `describe…Conformance` runners |
| `@keel-kit/log-stream/testing/transport` | neutral | `memoryTransport`, the in-process LogTransport (tests and development only) |

## API

```ts
// . (the wire)
const WIRE_VERSION = 1; const MIN_WIRE_VERSION = 1;          // a follower below MIN gets hello, then closed wire_unsupported
const RESET_REASONS: readonly ["behind", "ahead", "pruned", "epoch"]; type ResetReason;
const CLOSE_REASONS: readonly ["unauthorized", "forbidden", "gone", "bad_cursor", "unavailable", "revoked", "wire_unsupported"]; type CloseReason;
type From = Cursor | "head" | null;                          // null: from nothing; "head": live only, after a window() load
type ResetMessage = { t: "reset"; reason: ResetReason; cursor: Cursor; replay: "full" | "none" };
type ServerMessage<B = TypedBody> = { t: "hello"; wire: number } | { t: "replay"; epoch: string; changes: Change<B>[] }
  | { t: "caughtUp"; cursor: Cursor } | ({ t: "live" } & Frame<B>) | { t: "ephemeral"; body: B }
  | ResetMessage | { t: "closed"; reason: CloseReason };
type ClientMessage = { t: "subscribe"; sub: string; scope: string; from: From; wire: number; options?: Json }
  | { t: "unsubscribe"; sub: string };
const MAX_SUB_LENGTH = 256;                                  // the longest sub a server answers
const ServerMessageSchema: z.ZodType<ServerMessage>; const ClientMessageSchema: z.ZodType<ClientMessage>;
const StreamFailures: Failures<{ bad_cursor: {}; unauthorized: {}; forbidden: {}; gone: {}; body_too_large: {};
  malformed_json: {}; invalid_body: { field?: string }; wire_unsupported: {}; unavailable: {} }>; type StreamFailure;

// ./server
type Authorize = (a: { scope: string; options?: Json; request?: Request }) => Promise<Result<void, StreamFailure>>;
interface ServeOptions { maxReplay: number; replayPage: { limit: number; maxBytes: number }; keepAliveMs: number;
  writeTimeoutMs: number; clock: Clock; authorize: Authorize; revalidate?(): Promise<boolean>; logger?: Logger }
interface ServeSink { send(m: ServerMessage): Promise<void>; close(): void; ping?(): Promise<void> }
function serveScope(log: EventLog, scope: string, from: From, sink: ServeSink, o: ServeOptions): { done: Promise<void>; stop(): void };
function sseResponse(o: ServeOptions & { log: EventLog; scope: string; request: Request }): Promise<Response>;
function createWsSubscriptions(o: ServeOptions & { log: EventLog; send(text: string): void | Promise<void>; maxSubscriptions: number }):
  { handle(raw: unknown): boolean; close(): void };   // send may resolve once the socket took the text

// ./client
type ConnectionEnd = { reason: "dropped" } | { reason: "refused"; close: CloseReason; status?: number };
interface Connection { onMessage(fn: (m: ServerMessage) => void): void; onEnd(fn: (e: ConnectionEnd) => void): void; close(): void }
interface LogTransport { open(scope: string, from: From): Connection }
function sseTransport(o: { url(scope: string, from: From): string; fetch: FetchLike; headers?(): Record<string, string> }): LogTransport;
function wsTransport(o: { socket(): WebSocketLike | undefined; ids: IdSource; options?: Json }): LogTransport;
const FOLLOW_PHASES: readonly ["connecting", "replaying", "live", "backing_off", "closed"]; type FollowPhase;
interface FollowOptions<B extends TypedBody> { transport; scope; from: From; backoff: BackoffPolicy; clock; random;
  onChanges(c: Change<B>[]): void; onEphemeral?(b: B): void; onReset(r: ResetMessage | { t: "consumer" }): void | Promise<void>;
  onCaughtUp?(c: Cursor): void; onPhase?(p: FollowPhase): void; onClosed?(r: CloseReason): void; logger?: Logger }
function follow<B extends TypedBody>(o: FollowOptions<B>): { readonly cursor: Cursor | null; readonly phase: FollowPhase; close(): void };
function minCursor(heads: readonly Cursor[]): Cursor | null;   // null when empty or the epochs differ
function createLogFeed<B extends TypedBody>(o: Omit<FollowOptions<B>, "onChanges" | "onReset" | "onPhase" | "onEphemeral">): LogFeed<B>;

// ./ingest
type IngestItem<B> = { write: Write<B> } | { publish: B };
interface IngestBatch<B> { producerId: string; batch: number; items: IngestItem<B>[] }   // the POST body; IngestBatchSchema
const DROP_REASONS: readonly ["overflow", "refused", "gone", "stopped"]; type DropReason;
function createPusher<B>(o: { url; scope; producerId; fetch: FetchLike; headers?(); clock; random; backoff: BackoffPolicy;
  batchMs; quietMs; maxBatchBytes; maxBufferBytes; onDropped?(n: number, why: DropReason): void; logger? }):
  { push(i: IngestItem<B>): void; flush(): Promise<void>; stop(): Promise<void> };
type AuthorizeProducer = (a: { scope: string; producerId: string; request: Request }) => Promise<Result<void, StreamFailure>>;
interface IngestOptions { log: EventLog; scope: string; request: Request; authorize: Authorize; authorizeProducer: AuthorizeProducer;
  versionOf(body: TypedBody): number; maxBodyBytes: number; logger?: Logger }
function ingestResponse(o: IngestOptions): Promise<Response>;   // 200 { status: "landed" | "duplicate" }
const MAX_INGEST_NAME_BYTES: number;                        // event-log's MAX_NAME_BYTES (1024): the longest producerId or key
```

### The serve loop

- The order is hello, then either a replay or a reset, then caughtUp, then live frames. The loop subscribes to
  the hub before it reads, and the hub holds the frames that land during the replay. They are trimmed to what
  follows caughtUp and sent after it, so the hub's `maxQueued` also limits how many frames can wait behind a
  long replay.
- A cursor is reset when its epoch is not the scope's (`epoch`), when it is past the head (`ahead`), when it
  is below the pruned floor (`pruned`), or when it is more than `maxReplay` behind (`behind`). The replay is
  full only when `head.size <= maxReplay`. After `reset{replay: "none"}`, caughtUp at the head follows at once.
  A follower that starts from nothing on a scope larger than `maxReplay` is reset as `behind` with no replay.
  `"head"` gets caughtUp at once.
- Each send must be taken within `writeTimeoutMs`, or the stream ends. Every `keepAliveMs` the loop runs
  `revalidate`: false, or a throw, closes the stream as `revoked`. On SSE the loop then also writes a comment.
- When the hub ends a subscription, the loop closes the stream with `gone` for a dropped scope. For a scope
  that was reset, a follower that fell `maxQueued` behind, or a handler that failed, it closes with
  `unavailable`, and the follower reconnects.
- `serveScope` authorizes `{ scope }` after hello. A refusal is closed before anything is read: as
  `unauthorized` when authorize refused as `unauthorized` (credentials missing or expired), otherwise as
  `forbidden`.
  `sseResponse` and `createWsSubscriptions` authorize first with the request or with the subscription's
  options.
- hello names the wire the server speaks to this follower: the lower of the follower's version and
  `WIRE_VERSION`. A follower below `MIN_WIRE_VERSION` gets hello naming this server's wire, then closed
  `wire_unsupported`; refusing an old wire is the server's decision. On SSE a `?wire=` that is not a whole
  number counts as 0, so it is refused the same way.

### SSE

- The follower sends a cursor as `Last-Event-ID`, `"head"` as `?from=head`, and its wire version as `?wire=`.
  `?from=<cursor>` is also read. A malformed id or `from` answers 400 `bad_cursor`; it is never read as "from
  nothing".
- Every refusal before the stream starts is http-guard's ErrorBody response (`toErrorBody`, no-store): 400
  `bad_cursor`, 401 `unauthorized`, 403 `forbidden`, 410 `gone`, 400 `wire_unsupported` when authorize refuses
  the follower's wire, and 503 `unavailable` when authorize or the head read throws. The request's abort signal ends the serve loop and releases its subscription and timers.
- `sseTransport`'s `url` may return a relative URL; only its query is changed. A 401 (`unauthorized`), 403
  (`forbidden`) or 410 (`gone`), or a 4xx whose ErrorBody names a close reason, ends the connection as
  refused. Any other answer, and a `url()` or
  fetch that throws, is a drop. The stream sends `retry: 3000` with hello. Replay messages
  carry no id; caughtUp and live frames carry `<epoch>.<head>`. The headers are no-cache, no-transform and
  `X-Accel-Buffering: no`.

### WebSocket

- Frames are `{ ch: "log", ...ClientMessage }` from the follower and `{ ch: "log", sub, ...ServerMessage }` from
  the server. `handle` takes a parsed frame or its text, and returns false for other channels.
- Each subscribe gets its own hello and its own authorize call, with its options. A subscribe past
  `maxSubscriptions`, or a malformed one, is answered with closed `unavailable`; one whose only fault is a
  `from` that is not a cursor object, `"head"` or null is answered with closed `bad_cursor`, as SSE answers
  400. A frame whose `sub` is longer than `MAX_SUB_LENGTH` is not answered. The limit counts a stopped
  subscription until its authorize or store read returned, so cycling subscribe and unsubscribe cannot pile up
  work. A second subscribe with the same `sub` replaces the first, and an unknown unsubscribe does nothing.
- `send` may return a promise that resolves once the socket took the text, for example once its buffered
  amount drained. The write timeout then ends a subscription whose follower stopped reading, as on SSE; a
  `send` that returns nothing leaves backpressure to the app.
- The client transport ends a connection after a `closed` message, and `close()` sends an unsubscribe.

### follow and createLogFeed

- Every message goes through event-log's `step()`. Messages from a connection that was closed or replaced are
  dropped before they reach it. `onReset` is awaited before any later change is delivered.
- After a gap, or when the reader starts over while live, the follower resubscribes once, at once, but
  never twice in a row without a delay. A drop reconnects under base `retry`. A connection that reached live
  starts a fresh count after one first-attempt delay, so a server that closes every connection right after
  caughtUp is not reconnected to in a tight loop. Once the policy's attempts are spent, the follower calls
  `onClosed("unavailable")`. A transport whose `open` throws counts as a drop.
- A hello naming a wire above `WIRE_VERSION` ends the follower as `wire_unsupported`; an older one is the
  server's choice and is followed.
- `unauthorized`, `forbidden`, `gone`, `bad_cursor`, `revoked` and `wire_unsupported` end the follower. A
  consumer callback that throws also ends it, as `unavailable`, because its state is no longer known.
- `onClosed("unauthorized")` means the credentials were missing or expired (a 401, or an authorize that
  refused as `unauthorized`): refresh them and call `follow` again with `from: follower.cursor`.
  `onClosed("forbidden")` means the caller may not read the scope.
- `"head"` is sent again on each reconnect until a cursor is held. Ephemerals are delivered only while live.
- `createLogFeed` follows from its first subscriber until its last one leaves. Rows come from `changesToRows`.
  The phases connecting, backing_off and closed read as `offline`. A late subscriber gets the current phase
  and then only what follows. A subscriber whose handler throws is logged and the others go on. When the
  follower ends for good, `onClosed` says why and the next subscribe starts a new one.

### Ingest

- The pusher numbers its batches from 1 and keeps one POST in flight. Each batch goes through base `retry`
  with its number kept. Network failures, 401 and 403 (`headers()` is asked again, so a refreshed token goes
  out), 408, 429 and 5xx are retried, honouring `Retry-After`.
- 410 stops the pusher and reports everything it drops. A batch refused as malformed (400, 413 or another
  4xx) is dropped and reported through `onDropped` as `refused`.
- Past `maxBufferBytes` the oldest ephemerals are dropped. Writes never are, so a buffer of writes may grow
  past the cap. After `quietMs` without a POST, the pusher sends an empty batch.
- A batch whose retries are spent stays first, with its number, and is sent again in a later round. Each
  further round waits the policy's next delay past its own attempts (`maxAttempts`, then `+1`, …), capped at
  `maxMs`, so a server that keeps failing is not hit every `batchMs`; an answered batch resets the wait.
  `flush()` returns after one such round instead of spinning, and an explicit `flush()` sends at once.
- The items of one batch land through the sink: its writes as one frame, then its ephemerals, except the
  ephemerals pushed before the batch's first write, which go out first. An ephemeral pushed between two
  writes reaches followers after the frame of the whole batch; flush before it when the order matters.
- `stop()` flushes, then reports whatever is still unsent through `onDropped` as `stopped`, writes included,
  and so does every later push. Writes leave the pusher only by landing or through `onDropped`.
- `producerId` must be unique per pusher instance, for example a turn or session id. Batch numbers restart at
  1, and the store treats a batch at or below the last one landed as a duplicate.
- The handler checks in this order:
  1. authorize: 401 or 403;
  2. the size cap: 413 `body_too_large`, applied to Content-Length and to the streamed bytes (`maxBodyBytes`
     is a whole number from 0, or InvariantError);
  3. the JSON: 400 `malformed_json`;
  4. the batch schema: 400 `invalid_body` with the field. Beyond the shape, a written body's strings and
     property names, a key, an extend's field and the producerId hold no U+0000 and no lone surrogate (JSON
     escapes carry both, and no log store can keep them), and a key or producerId is non-empty and at most
     `MAX_INGEST_NAME_BYTES` in UTF-8. These are event-log's own store rules (`nameProblem`,
     `unstorableTextAt`, `MAX_NAME_BYTES`), so the wire refuses exactly what a store would;
  5. `authorizeProducer`: 401 or 403 for a producerId the caller does not own;
  6. each write's type through `versionOf`: 400 `invalid_body` for a reserved or unregistered type;
  7. event-log's writer rules on the batch alone (`planWrites` over nothing stored): 400 `invalid_body`
     with the write's field (`items.<i>.write`) or `items` for a combination, for example an extend whose
     body lacks its field as text or extends `type`. Nothing is published before these checks pass.
- It then calls `createSink(log, scope).apply(ops, { producer })` and answers 200 `{ status: "landed" }` or
  `{ status: "duplicate" }`, or 410 `gone`. An authorize or store that throws answers 503 `unavailable`, which
  the pusher retries. One refusal is decided only by what is stored and still answers 503: an extend of a
  stored entry whose field holds no text.
- `authorizeProducer` is the security boundary of the producer numbering: a caller allowed to push as any
  producerId can claim another producer's batch numbers and turn its writes into duplicates. Allow only the
  ids the caller owns, for example ones derived from its session.

## A minimal server

SSE and ingest on `node:http` over a log whose store is the app's (for example event-log-postgres's
`pgLogStore`, with its `pgWakeups` over the app's pg-kit Listener). Start the hub before the Listener, so the
log's channel is LISTENed when the Listener starts.

```ts
import http from "node:http";
import { systemClock } from "@keel-kit/base";
import { createEventLog } from "@keel-kit/event-log";
import { toRequest, writeResponse } from "@keel-kit/http-guard/node";
import { ingestResponse } from "@keel-kit/log-stream/ingest";
import { sseResponse } from "@keel-kit/log-stream/server";

const clock = systemClock();
const log = createEventLog({ reader: store, writer: store, wakeups, clock, maxQueued: 256,
  readPage: { limit: 500, maxBytes: 1_000_000 }, logger });
await log.start();
await listener.start();

const serve = { maxReplay: 1_000, replayPage: { limit: 100, maxBytes: 200_000 }, keepAliveMs: 15_000,
  writeTimeoutMs: 5_000, clock, authorize, logger };   // authorize: (a) => Result from the app's sessions

http.createServer(async (req, res) => {
  const request = toRequest(req, { response: res });
  const [, kind, scope] = new URL(request.url).pathname.match(/^\/(stream|ingest)\/([^/]+)$/) ?? [];
  const response =
    kind === "stream" && req.method === "GET"
      ? await sseResponse({ ...serve, log, scope: decodeURIComponent(scope), request })
      : kind === "ingest" && req.method === "POST"
        ? await ingestResponse({ log, scope: decodeURIComponent(scope), request, authorize,
            authorizeProducer, versionOf, maxBodyBytes: 64_000, logger })
        : new Response("not found", { status: 404 });
  await writeResponse(res, response, { logger });
}).listen(8080);
```

For WebSocket, create one `createWsSubscriptions({ ...serve, log, send, maxSubscriptions })` per socket,
hand it every message through `handle`, and call `close()` when the socket closes. A follower reset as
`behind` with `replay: "none"` loads the scope's recent entries through the app's own route over
event-log's `window()`; this package has no wire for window pages.

## Seams

The package owns `transport` (`keel.seams`). The app passes in fetch (`FetchLike`), its socket
(`WebSocketLike`), `Authorize` and `revalidate`, which usually come from auth's `authenticate`. It also passes
`Clock`, `Random`, `IdSource` and `logger?: Logger`.

```ts
// ./testing
interface TransportUnderTest extends LogTransport { dropAll(): void }   // ends every open connection as a network drop
type TransportFactory = (log: EventLog, serve: ServeOptions) => Promise<TransportUnderTest>   // wires the transport to the serve loop of log
transportContract: Contract<TransportFactory>; followContract: Contract<TransportFactory>
describeTransportConformance(make: TransportFactory, api: TestApi, o?: RunOptions): void
describeFollowConformance(make: TransportFactory, api: TestApi, o?: RunOptions): void
// ./testing/transport
memoryTransport(log: EventLog, serve: ServeOptions): LogTransport & { readonly openConnections: number; dropAll(): void }
```

The contracts build their own world for each case: event-log's `memoryLogStore` with the `test.` types, a
hub on base's fake clock, and `ServeOptions` whose `authorize` (recording each call) and `revalidate` they
switch. They hand the log and the options to the factory. A transport implementation therefore runs its
real server end inside the factory, for example `sseResponse` behind base's `fakeFetch`, and wires
`dropAll` to whatever drops its network. `followContract` runs `follow()` and `createLogFeed` over that
transport. Cases that need HTTP or a stalled socket (each error status, an old wire, the write timeout)
are unit tests of the server ends, not contract cases.

## Testing

- `test/transport.contract.test.ts` runs `transportContract` on four transports: `memoryTransport`, SSE over
  base's fake fetch, SSE re-chunked into 1-byte pieces, and WebSocket over base's fake socket piped into
  `createWsSubscriptions`. The cases are:
  - hello first, then the replay and a single caughtUp, with authorize asked about the scope opened;
  - resuming from a cursor;
  - each reset reason, with a full or an empty replay decided by size, and a follower from nothing on a
    scope above `maxReplay`;
  - live frames buffered behind a replay that is held at its read;
  - `"head"` getting an immediate caughtUp;
  - a false revalidate closing the stream as revoked, after which the connection ends once;
  - a dropped connection ending once as `dropped`, with nothing delivered after it;
  - a drop closing the stream as gone, and a dropped scope refused as gone;
  - authorize refusals closing as unauthorized or forbidden, as refused, before anything is read;
  - two subscriptions kept apart, each scope authorized once;
  - an ephemeral reaching a live follower;
  - no message after close.

  The same file runs `followContract` on `memoryTransport`, SSE and WebSocket: extend text surviving a drop
  mid-stream with no doubled text, also as `createLogFeed` rows; a drop after live waiting one backoff delay,
  then resuming from its cursor; a reset scope reconnecting after one delay with onReset awaited before the
  new epoch. It also runs event-log's `logFeedContract` against `createLogFeed` over SSE.
- `test/serve.test.ts` covers the SSE framing, headers and ids, and each error status with its ErrorBody,
  503 included. It also covers:
  - the keep-alive comment, `?from=<cursor>`, and Last-Event-ID winning over it;
  - an old wire on SSE and on WebSocket, and hello naming the lower of two wires;
  - authorize receiving the request itself, and each WebSocket subscription's own options;
  - the write timeout, on a stalled sink and on a WebSocket whose sends are not taken;
  - a client that cancels mid-replay, and a request that is aborted, each releasing the hub subscription and
    every timer;
  - the hub's `dropped` and `reset` closes;
  - a revalidate that throws;
  - the WebSocket subscription limit, which counts a stopped subscription until its authorize returned,
    malformed frames, a malformed `from` and bad cursors.
- `test/transport.test.ts` covers `sseTransport`'s answer mapping (a 5xx or an HTML page is a drop; 400, 401,
  403 and 410 are refusals, 401 as `unauthorized`), its headers, relative and absolute URLs and a `url()` that throws; the WebSocket
  unsubscribe on close and its options; and `memoryTransport`'s open count.
- `test/follow.test.ts` covers:
  - the backoff schedule and giving up;
  - one resubscribe per gap, with the replaced connection ignored, and never two at once in a row;
  - a server that closes right after caughtUp being reconnected to after a delay;
  - a fresh count once a connection reached live;
  - an `open` that throws, and the hello wire rule;
  - ephemerals only while live, and `onCaughtUp`;
  - onReset being awaited;
  - `"head"` kept until a cursor is held;
  - each close reason;
  - a consumer that throws;
  - extend text surviving a reconnect mid-stream with no doubled text, also as `createLogFeed` rows;
  - two scopes multiplexed on one socket;
  - the feed's start and stop, a late subscriber's phase, offline while backing off, a subscriber that
    throws, and a restart after a final close;
  - `minCursor`.
- `test/ingest.test.ts` covers:
  - a retried batch landing once when its answer was lost, with its ephemeral published once, also for a
    batch of ephemerals only;
  - one POST in flight, and batches split at `maxBatchBytes`;
  - an overflow dropping only ephemerals;
  - 410 after a drop;
  - `Retry-After` on 503 and 429, 401 and 403 retried with fresh `headers()`, and a batch the server refuses
    with 400;
  - a batch whose retries are spent staying first, later rounds backing off further while the server keeps
    failing, and `stop()` reporting what it leaves unsent;
  - the empty batch sent after a quiet period;
  - every refusal of the handler, in its order, including a declared Content-Length, text no store can hold
    (U+0000, lone surrogates), empty and over-long keys and producerIds, and writes event-log's writer
    rules refuse;
  - a batch refused that way dropped as `refused`, with the writes behind it landing;
  - a producerId the caller does not own, a refused type publishing nothing, and 503 for a failing
    authorize, store or a log without a writer.
- `test/sse.test.ts` covers the SSE encoder and the incremental decoder: pieces of 1, 2, 3, 7 and 1000
  characters, a CRLF split across pieces, a BOM, comments, and UTF-8 split inside a character.

## Lessons

- A stream that cannot resume from a cursor loses rows on every reconnect. Resumption is part of the wire, not
  an add-on.
- Subscribe to the hub before reading the replay, and hold the live frames until caughtUp. Reading first
  loses whatever lands between the read and the subscribe.
- A reset says why it happened and where the scope now stands. A reset that carries only the head leaves the
  follower unable to tell a pruned history from a new epoch.
- A malformed cursor is an error. Treating it as "from nothing" silently replays everything, or nothing.
- The follower must drop messages from a connection it replaced. The reader cannot tell connections apart,
  and a late frame from the old connection reads as a gap or a duplicate.
- A native EventSource reconnects with a stale Last-Event-ID and cannot set headers, so SSE runs on fetch.
- Pushed batches carry a number that the store deduplicates per producer. A retry after a lost answer then
  lands once, and its ephemerals are not published again.
- Reconnecting at once after a live connection ends turns a server that closes every connection into a
  reconnect storm. A connection that reached live earns a fresh count, not a zero delay.
- Numbered batches are only as safe as the binding of producer to caller. Whoever may push as any producerId
  can claim its batch numbers.
- A refusal that means "the server is broken" must not look like "your body is bad". Mapping every invariant
  failure to 400 makes a misconfigured server drop a producer's writes.
- The reverse holds too: input no store can keep (U+0000, a lone surrogate, an over-long key) must be refused
  at the boundary as the caller's. Left to the store, it throws as a server failure, answers 503, and the
  pusher retries the batch, and every write behind it, forever.
- Missing credentials and denied access need different close reasons. Folding 401 into `forbidden` leaves an
  app unable to tell "refresh the token" from "stop".

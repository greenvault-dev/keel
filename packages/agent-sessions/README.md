# @keel-kit/agent-sessions

## Purpose

Run independent sessions over an injected agent backend. Each app key has one session handle, permission policy, command queue and ordered event stream. All entries are platform neutral.

## Install

After publication, install the package with its peers. Use Node 22.18 or newer on Node.

```sh
pnpm add @keel-kit/agent-sessions @keel-kit/agent-contract @keel-kit/base @keel-kit/event-log @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit
```

Only the conformance suite needs contract-kit.

## API

```ts
import { createSessionManager, askFor, denyAll } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { createDispatchHandler } from "@keel-kit/agent-sessions/http";
import { createSink } from "@keel-kit/event-log";

const manager = createSessionManager({
  backend, clock, ids, random, store, specFor,
  policy: askFor(["question", "permission"], denyAll),
  sinkFor: key => createSink(log, key, { route: agentLogRoute() }),
  requestTimeoutMs: { permission: 60_000, question: null },
  idleStopMs: 300_000, readyTimeoutMs: 15_000, maxQueued: 4,
  restart: { baseMs: 500, maxMs: 5_000, jitter: "full", maxAttempts: 3 },
  coalesce: { windowMs: 50, maxBytes: 16_384 },
});

const dispatch = createDispatchHandler(manager, { authorize });
const result = await manager.dispatch(key, {
  op: "send", clientId: ids.next(), content: [{ type: "text", text: "Hello" }],
});
```

These settings are examples. A send or configure starts the session lazily. The manager saves a minted handle before starting and saves each ready handle. A saved handle takes precedence over startup handle and fork options. A crash settles open work before the first restart attempt. The attempt budget includes that attempt. Authentication, engine and spec failures end retries. Use `phase(key)` or `onPhase` to follow progress, `stop(key)` to release one session and `shutdown(graceMs)` to stop accepting work and bound the wait for all sessions.

Dispatch returns an agent-contract `Settled`. For a backend without mid-turn delivery, a queued result acknowledges the in-memory FIFO. Withdraw by clientId before dequeue. A failed turn leaves the queue intact. Explicit stop discards waiting sends. A native queue or steering backend receives sends directly. `turnFor` replaces the command's turn input when handing it to the backend and receives the originating tabId.

Policies can use `allowTools`, `byRisk`, `askFor`, `denyAll` and `firstOf`. The latter tries policies until one allows or denies, otherwise it asks. A decision-risk request always waits for a person. Install or clear a key's override with `setPolicyOverride(key, policy?)`. An owner identified by `ownsRequest` answers through `ownerRespond`. Keep that method on the trusted side. Missing and null deadlines leave a request open. On expiry the manager denies, falls back to cancel when deny is unavailable, and interrupts if neither can close the request.

The HTTP handler accepts a Fetch Request containing `{ key, command, tabId? }`. Authorize it to a key and principal or return a failure from `DispatchAuthFailures`. The handler checks key equality. The app authenticates any identity in command metadata before trusting it. Responses are 200 with Settled or an ErrorBody for invalid input (400), unauthorized (401), forbidden (403) or shutdown (409).

## Seams

Provide a `SessionStore` that loads and saves a snapshot of `{ handle }` per key, plus the backend, policy, start spec factory, clock, randomness, ids and sink factory. Register agent-contract's `agentEventTypes` with the log. Use separate sinks on the same log and scope for product writes. The manager caches its sink per key, drains buffered deltas before another sink writes and cancels its hook on stop. A failed append stops the session. Taps run in order after the corresponding writes land. A tap failure is logged and later taps still run.

The default route extends text per item and channel. A final appends the completed item and removes its channel keys. With `agentLogRoute({ deltas: "publish" })` deltas are ephemeral and only finals persist the completed content. Standalone `createDeltaCoalescer` groups adjacent deltas up to the configured UTF-8 byte budget or window. A single input stays intact. Await `drain()` for the write to land. Omitting coalescing from the manager flushes immediately.

## Testing

```ts
import { describeSessionStoreConformance } from "@keel-kit/agent-sessions/testing";
import { memorySessionStore } from "@keel-kit/agent-sessions/testing/session-store";
import { vitestApi } from "@keel-kit/contract-kit/vitest";

describeSessionStoreConformance(memorySessionStore, vitestApi);
```

Run the same `sessionStoreContract` against a fresh instance of the app store. The manager tests use the scripted backend and a fake clock.

## Lessons

A queued send can outlive a settings change. Resolve context when delivering it. Keep outcomes independent of the event lane so pending commands can receive the events that settle them.

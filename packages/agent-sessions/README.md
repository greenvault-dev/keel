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
import { createSessionManager, standardModes } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { createDispatchHandler } from "@keel-kit/agent-sessions/http";
import { createSink } from "@keel-kit/event-log";

const manager = createSessionManager({
  backend, clock, ids, random, store, specFor,
  ...standardModes(),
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

These settings are examples. A send or configure starts the session lazily. The manager saves a minted handle before starting and saves each ready handle. A saved handle takes precedence over startup handle and fork options. Until a turn has completed the record is `provisional`, because an engine may write a session down only with its first answer. If the backend's history does not know such a handle, the next start opens a new session from `specFor` and keeps what the person chose. The same happens if the backend rejects the handle and no history can say more. **Let `readHistory` look in the same home as the session.** If it looks in another one, the manager takes the handle for unknown and starts over without the first message. A crash settles open work before the first restart attempt. The attempt budget includes that attempt. Authentication, engine and spec failures end retries. A start that fails is `refused` with the message its `session_exited` carries, if there is one, and every start the backend rejects is logged as `session.start_rejected`. Use `phase(key)` or `onPhase` to follow progress, `stop(key)` to release one session and `shutdown(graceMs)` to stop accepting work and bound the wait for all sessions.

Dispatch returns an agent-contract `Settled`. For a backend without mid-turn delivery, a queued result acknowledges the in-memory FIFO. Withdraw by clientId before dequeue. A failed turn leaves the queue intact, and so does a crash. A native queue or steering backend receives sends directly. `turnFor` replaces the command's turn input when handing it to the backend and receives the originating tabId.

Policies can use `allowTools`, `byRisk`, `askFor`, `denyAll` and `firstOf`. The latter tries policies until one allows or denies, otherwise it asks. A policy answers permission requests only. Questions and forms always go to the person, also under `denyAll`. A deny counts whatever risk the engine gave the request, and an allow counts unless that risk is `decision`. A policy that throws or returns anything else denies that one request and logs `session.policy_failed`. The chat goes on. A policy may take up to `policyTimeoutMs`, 30 seconds unless you set it, and counts as failed after that. If the mode changed meanwhile, it is asked again. If the person stops the turn or the engine takes the request back while the policy is thinking, the request never appears and the late answer is ignored. A request that the policy answered lands as `request_open` with `by: "policy"`. Install or clear a key's override with `setPolicyOverride(key, policy?)`. An owner identified by `ownsRequest` answers through `ownerRespond`. Keep that method on the trusted side. Missing and null deadlines leave a request open. On expiry the manager denies, falls back to cancel when deny is unavailable, and interrupts if neither can close the request.

### Modes

A mode says how freely the assistant may act. `standardModes()` returns the `modes` and the `policy` for Read and Auto. A chat starts in Auto. `standardModes({ full: true })` adds Full.

| Tool | read | auto | full |
| --- | --- | --- | --- |
| Your tool with family `read` or `search` | runs | runs | runs |
| Your tool without a mark | refused | runs | runs |
| Your tool with `askFirst: true`, whatever its family | refused | asks | runs |
| Engine tool that reads or searches | runs | runs | runs |
| Engine web access | asks | asks | runs |
| Any other tool you did not supply | refused | asks | runs |

**A tool of yours that sends something and carries no mark runs in Auto without a question, so give it `askFirst: true`.** In Full the engine can still put a step to the person by rating it `decision`.

Give the tool a `title` such as "Send order" as well. The manager puts it on every call and question of that tool, so a chat shows it in place of the name. A title that comes from the model or from a connected server is dropped.

The table covers what the engine asks about. Claude runs shell commands that only read, such as `ls` or `git status`, without asking, also in a mode of yours that forbids the shell. If the shell must not run at all, leave it out through `spec.tools`. With `modes` on the Claude CLI, `specFor` must set `settingSources: []`, because the allow rules in the person's own settings would answer in your place. Without it the start ends in `spec_rejected`.

Your own mode is an id and a policy. This one runs two of your tools and never a third, such as one that sends. Name a tool of yours as `mcp__<server>__<tool>`, where the server is its key in `spec.mcp.strict`:

```ts
import { allowTools, byMode, createSessionManager, denyAll, standardModes, standardPolicies } from "@keel-kit/agent-sessions";

const { modes } = standardModes();
const kitchen = allowTools(
  [{ name: "mcp__app__find_recipe" }, { name: "mcp__app__save_list" }],
  () => ({ verdict: "deny", message: "Not run. This chat only finds recipes and saves lists." }),
);
const manager = createSessionManager({
  ...options,
  modes: { ids: [...modes.ids, "kitchen"], start: "kitchen" },
  policy: byMode({ ...standardPolicies, kitchen }, denyAll),
});
```

The assistant reads `message`. It is not shown to the person, whose chat says "Not allowed in this mode · Send order". Add `forPerson` where the person should know more. The chat then shows that text under the name of the step, exactly as you wrote it, so use the person's language. A policy that needs the marks of your tool finds them in `ctx.declared`, which is absent for every other tool.

The manager owns the mode. A `configure` with an unknown id is refused, a known one holds from the next tool call of a running turn, and `session_ready` and `settings` events carry your ids. `specFor` may name one of them as the start of a chat. Requests offer no permission for the whole session, because the engine would then stop asking and a later Read could not hold. Modes need a backend that announces `hostPolicy`. Creating the manager throws on any other.

A change of mode also counts for a permission question that is already open. The policy judges it again in the new mode. A deny closes it at every risk, an allow answers it unless its risk is `decision`, and otherwise it stays with the person. Until that verdict is there, an allow from the person waits, and after a deny it is refused. It also waits for a change of mode that was dispatched before it and is still being saved. If that change fails, the old mode stays and the allow counts. A deny, a cancel and an interrupt never wait. Questions, forms and requests with an owner stay as they are.

Leave out `modes` and a chat offers the modes of its engine. **Then replace the policy too, with `() => ({ verdict: "ask" })`.** The policy of `standardModes`, or a leftover `byMode` that ends in `denyAll`, refuses whatever the engine asks in a mode it does not know, and it would apply its own rule for `auto` to the engine's mode of that name. A question that is open when the mode changes stays open here, and the person's answer counts, because the engine asked it. If the engine changes its mode itself, or does not start in the saved one, the mode it reports is saved.

The model, effort and mode a person chooses are saved with the handle and win over `specFor` at every later start. If the engine exits with `spec_rejected` on them, the manager logs `session.start_rejected` and starts again without the model and effort, but in the saved mode. Only if the engine rejects that too does it drop an engine mode, and the chat gets one `mode_not_offered` notice. A mode of yours stays for as long as you offer it. After that the chat gets the same notice and goes on in the start mode.

### Stopping

An interrupt first takes back every message that still waits in the manager, on any backend. Each lands as a prompt item with the delivery `withdrawn`, so every client learns of it and the person gets the text back. No waiting message starts the next answer. This covers a message whose `turnFor` is still running and one that waits for the engine to start. Its clientId stays free, so the same message can be sent again. `stop(key)` and `shutdown` take waiting messages back in the same way.

How the answer reads afterwards, by `endingOf` of the [contract](../agent-contract/README.md#transcript):

| What ended it | Ending |
|---|---|
| `interrupt`, or `stop(key)` | `stopped` |
| `shutdown(graceMs)` | `interrupted`, because no person stopped it |
| the engine crashed and its session can go on | `interrupted` |

### After a crash of your app

If the process dies, nobody writes the end of the running chats. They keep showing work or a question that no one can answer. Before you serve chats again, write the missing end. The chats to look at are the keys your session store holds:

```ts
import { endUnfinished } from "@keel-kit/agent-sessions";

await endUnfinished({ log, keys, sinkFor });
```

It expires open requests, cancels open tools and marks them `lost` where they may have run, gives back messages that waited and ends the answer with the reason `lost`. Chats that ended properly stay as they are. Call it before the manager takes its first command, and also after a `shutdown` whose grace ran out. A message that waited in the manager's own memory was never in the log, so only the client that sent it still has it.

### Another backend for existing chats

A saved handle belongs to the backend that made it. Another backend does not know it, so a chat that already has an answer refuses every message. Give the new backend a session store of its own, or give the chats new keys. Either way the new engine does not know what was said before.

### Dispatch over HTTP

The HTTP handler accepts a Fetch Request containing `{ key, command, tabId? }`. Authorize it to a key and principal or return a failure from `DispatchAuthFailures`. The handler checks key equality. The app authenticates any identity in command metadata before trusting it. Responses are 200 with Settled or an ErrorBody for invalid input (400), unauthorized (401), forbidden (403) or shutdown (409).

## Seams

Provide a `SessionStore` that loads and saves a snapshot of `{ handle, settings?, provisional? }` per key, plus the backend, policy, start spec factory, clock, randomness, ids and sink factory. `save` replaces the whole record, so a field it leaves out is forgotten. Register agent-contract's `agentEventTypes` with the log. Use separate sinks on the same log and scope for product writes. The manager caches its sink per key, drains buffered deltas before another sink writes and cancels its hook on stop. A failed append stops the session. Taps run in order after the corresponding writes land. A tap failure is logged and later taps still run.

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

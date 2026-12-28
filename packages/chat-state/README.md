# @keel-kit/chat-state

## Purpose

Use one store per session. Give it a complete replaying feed for that key: `createLogFeed` in `@keel-kit/log-stream/client` follows the log over the network. No transport means read-only. Register `chatCopy` with the app's copy provider for English and German.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges.

```sh
pnpm add --save-exact "@keel-kit/chat-state@$CHAT_STATE_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/agent-contract@$AGENT_CONTRACT_VERSION" "@keel-kit/ask@$ASK_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/log@$LOG_VERSION" "@keel-kit/log-stream@$LOG_STREAM_VERSION" "@keel-kit/http-guard@$HTTP_GUARD_VERSION" zod@4
```

## API

```ts
import { systemClock, systemIds, systemRandom } from "@keel-kit/base"
import { createChatStore, httpTransport } from "@keel-kit/chat-state"
import { createLogFeed, sseTransport } from "@keel-kit/log-stream/client"

const feed = createLogFeed({
  scope: key,
  from: null, // the whole log
  transport: sseTransport({
    fetch: (url, init) => fetch(url, init),
    url: (scope) => "/stream?key=" + encodeURIComponent(scope),
  }),
  backoff: { baseMs: 500, maxMs: 5000, jitter: "full" },
  clock: systemClock,
  random: systemRandom,
})
const store = createChatStore({
  key, feed, tabId, clock: systemClock, ids: systemIds,
  transport: httpTransport({ fetch: (url, init) => fetch(url, init), url: "/dispatch" }),
  meta: () => ({ author: personId }),
})
const unsubscribe = store.subscribe(() => render(store.getState()))
render(store.getState())
store.setDraft({ text: "Summarize this thread" })
await store.send()
unsubscribe()
store.dispose()
```

## Seams

Use row keys for reconciliation. Retry a failed prompt with its key. The feed confirms delivery and closes requests. A refusal leaves a request open. Include `askProductFold` when overriding `rows.products` to keep suspended questions. Answer them with `answerAsk`, and use `respond` for session decisions. Attach the server's ask closer to persist closure. Product folds key their own events and can replace a request while a proposal is open.

### Permission requests

A permission request that the server's policy answered is no question to the person, so it gives no row. The tool's own row shows the outcome, `denied` included. The log still opens and closes such a request, with `by: "policy"` on the opening. A refusal without a tool row keeps its card. When a change of mode answers a question the person has already seen, its row has `byNewMode`.

### Modes

`chatModes(state)` describes the control that says how freely the assistant may act: the `current` mode, a `pending` one and the `modes` in display order, with words from `chatCopy`. It returns nothing with fewer than two modes, or when a session does not say which one it is in.

```ts
const control = chatModes(store.getState(), {
  before: { ids: ["read", "auto"], start: "auto" }, // until the session has started
  labels: { auto: { name: msg(appCopy, "fast") } }, // your words win, by mode id
})
if (control?.modes.some((m) => m.id === "plan")) await store.configure({ mode: "plan" })
```

A chosen setting is in `pendingSettings` at once. It leaves when the log shows the change or the change fails.

`openQuestion` is set while a permission request from before the last change of mode is still open. With an engine's modes the person's answer counts. With modes of your own the server's policy judges the question again and may close it. It comes from the log, so it is there again after a reload, and goes away with the question.

The form helper supports flat JSON Schema objects with required fields, strings (including multiline and string enums), numbers, integers and booleans. Unsupported constraints return a failure. Never submit secrets as persisted answers.

`/threads` orders thread summaries, and `/ansi` returns styled text spans.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run the three conformance functions under `/testing` with a contract-kit runner. Memory implementations live in `/testing/chat-transport`, `/testing/thread-source` and `/testing/draft-store`.

## Lessons

Keep the optimistic client id when the prompt lands. The store increments `localSendCount` when it adds a new outgoing prompt to the outbox. Retries and replay leave the count unchanged. A request can close on another device before the local response arrives, so only the log closes a card.

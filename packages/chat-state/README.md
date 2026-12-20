# @keel-kit/chat-state

## Purpose

Use one store per session. Give it a complete replaying feed for that key. No transport means read-only. Register `chatCopy` with the app's copy provider for English and German.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges.

```sh
pnpm add --save-exact "@keel-kit/chat-state@$CHAT_STATE_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/agent-contract@$AGENT_CONTRACT_VERSION" "@keel-kit/ask@$ASK_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/log@$LOG_VERSION" zod@4
```

## API

```ts
import { createChatStore, httpTransport } from "@keel-kit/chat-state"
import { systemClock, systemIds } from "@keel-kit/base"

const store = createChatStore({
  key, feed, tabId, clock: systemClock, ids: systemIds,
  transport: httpTransport({ fetch, url: "/dispatch" }),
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

Use `createDraftStore()` for an in-memory composer cache scoped to one author. Pass a `DraftStore` adapter for durable storage and validate persisted data with `DraftSchema`. The cache keeps the last local value while a browser storage write is unavailable. The [workspace client](../../tools/workspace-example/src/client.ts) uses the device package’s `storedItem` for serialization and access handling.

Use row keys for reconciliation. Retry a failed prompt with its key. The feed confirms delivery and closes requests. A refusal leaves a request open. Include `askProductFold` when overriding `rows.products` to keep suspended questions. Answer them with `answerAsk`, and use `respond` for session decisions. Attach the server's ask closer to persist closure. Product folds key their own events and can replace a request while a proposal is open.

The form helper supports flat JSON Schema objects with required fields, strings (including multiline and string enums), numbers, integers and booleans. Unsupported constraints return a failure. Never submit secrets as persisted answers.

`/threads` orders thread summaries, and `/ansi` returns styled text spans.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run the three conformance functions under `/testing` with a contract-kit runner. Memory implementations live in `/testing/chat-transport`, `/testing/thread-source` and `/testing/draft-store`.

## Lessons

Keep the optimistic client id when the prompt lands. A request can close on another device before the local response arrives, so only the log closes a card.

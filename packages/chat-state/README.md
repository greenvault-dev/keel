# @keel-kit/chat-state

## Purpose

Use one store per session. Give it a complete replaying feed for that key. No transport means read-only. Register `chatCopy` with the app's copy provider for English and German.

## Install

Use the same exact VERSION for the package and its toolkit peers.

```sh
pnpm add --save-exact "@keel-kit/chat-state@$VERSION" "@keel-kit/base@$VERSION" "@keel-kit/agent-contract@$VERSION" "@keel-kit/ask@$VERSION" "@keel-kit/event-log@$VERSION" "@keel-kit/copy@$VERSION" "@keel-kit/result@$VERSION" "@keel-kit/log@$VERSION" zod@4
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

Use row keys for reconciliation. Retry a failed prompt with its key. The feed confirms delivery and closes requests. A refusal leaves a request open. Include `askProductFold` when overriding `rows.products` to keep suspended questions. Answer them with `answerAsk`, and use `respond` for session decisions. Attach the server's ask closer to persist closure. Product folds key their own events and can replace a request while a proposal is open.

The form helper supports flat JSON Schema objects with required fields, strings (including multiline and string enums), numbers, integers and booleans. Unsupported constraints return a failure. Never submit secrets as persisted answers.

`/threads` orders thread summaries, and `/ansi` returns styled text spans.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run the three conformance functions under `/testing` with a contract-kit runner. Memory implementations live in `/testing/chat-transport`, `/testing/thread-source` and `/testing/draft-store`.

## Lessons

Keep the optimistic client id when the prompt lands. A request can close on another device before the local response arrives, so only the log closes a card.

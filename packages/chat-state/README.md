# @keel-kit/chat-state

Use one store per session. Give it a complete replaying feed for that key. No transport means read-only. Register `chatCopy` with the app's copy provider for English and German.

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

Use row keys for reconciliation. Retry a failed prompt with its key. The feed confirms delivery and closes requests. A refusal leaves a request open. Include `askProductFold` when overriding `rows.products` to keep suspended questions. Answer them with `answerAsk`, and use `respond` for session decisions. Attach the server's ask closer to persist closure. Product folds key their own events and can replace a request while a proposal is open.

The form helper supports flat JSON Schema objects with required fields, strings (including multiline and string enums), numbers, integers and booleans. Unsupported constraints return a failure. Never submit secrets as persisted answers.

`/threads` orders thread summaries, and `/ansi` returns styled text spans. Run the three conformance functions under `/testing` with a contract-kit runner. Memory implementations live in `/testing/transport`, `/testing/thread-source` and `/testing/draft-store`.

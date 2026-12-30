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

Use `createDraftStore()` for an in-memory composer cache scoped to one author. Pass a `DraftStore` adapter for durable storage and validate persisted data with `DraftSchema`. The cache keeps the last local value while a browser storage write is unavailable. The [workspace client](../../tools/workspace-example/src/client.ts) uses the device package’s `storedItem` for serialization and access handling. `quoteMessage(draft, text)` puts a text as a quotation above what the draft holds.

A message that the assistant never read goes back to the draft, in front of what was typed since. That happens on Withdraw and when an answer is stopped, also in a chat that opens only later. The draft notes in `returned` which messages came back, so that a reload or a second tab does not bring them twice. Persist the whole draft, `returned` included. An adapter may have `stored(key)`, which reads the saved draft past its own cache. `createDraftStore(storage)` has it. An answer to a question does not go back.

Use row keys for reconciliation. Retry a failed prompt with its key. The feed confirms delivery and closes requests. A refusal leaves a request open. Include `askProductFold` when overriding `rows.products` to keep suspended questions. Answer them with `answerAsk`, and use `respond` for session decisions. `beforeResponse` runs before such a decision goes out, for example to store the text that the question is about. When it returns a sentence, the decision stays here, the request stays open and its row says that sentence as `refusal`. Return `{ reason, until }` for a sentence that goes away once the promise `until` resolves. Attach the server's ask closer to persist closure. Product folds key their own events and can replace a request while a proposal is open.

A product row stands with the answer that made it, before the next prompt. Return the turn from `turnId(state)` when your event carries it. Without one the row belongs to the last turn that had started when the event came, which is right unless the next turn has already begun.

```ts
const edits: ProductFold = {
  prefix: "document.",
  key: (r) => "edit:" + r.seq,
  fold: (_, r) => r.body,
  turnId: (state) => EditSchema.parse(state).turnId,
}
```

### Tool names

`describeTool(call, formats?)` words a step for a person. `title` says what it does and `question` asks for it, for example "Run "pnpm test"" and "Run "pnpm test"?". An app gives its own tool a `title` in its InprocTool. A tool without one is named from its name and server, such as "Send order · keel", and counts as `uncertain`. A step that lists `changes` with a `path` each reads as the number of files it writes. `running` and `done` say the same while it runs and afterwards. The exact name is in `tool`.

`facts` is what a person should see at once, as label and value, and `more` is every other field of the input. Show both somewhere. A step you have not put into words has `described: false`, so show its `tool` as well.

Put a tool of yours into words with a `ToolFormat`:

```ts
const send: ToolFormat = {
  server: "app", name: "send_report", family: "mcp",
  describe({ to, version }) {
    if (typeof to !== "string") return undefined // then the chat shows the input as it is
    return {
      activity: msg(appCopy, "send", { to }),      // Send the report to Mira
      running: msg(appCopy, "sending", { to }),    // Sending the report to Mira…
      permission: msg(appCopy, "sendAsk", { to }), // Send the report to Mira?
      outcome: msg(appCopy, "sent", { to }),       // Sent the report to Mira
      facts: [
        { field: "to", label: msg(appCopy, "to"), value: { data: to } },
        { field: "version", label: msg(appCopy, "version"), value: { data: String(version) } },
      ],
    }
  },
}
```

A fact names the input `field` it tells. Fields that no fact names are listed under More, so nothing is approved unseen. `was` on a fact is the text that stood there before, and the chat shows both.

### Permission requests

A permission request that the server's policy answered is no question to the person, so it gives no row. The tool's own row shows the outcome, `denied` included. The log still opens and closes such a request, with `by: "policy"` on the opening. A refusal without a tool row keeps its card. When a change of mode answers a question the person has already seen, its row has `byNewMode`.

A closed request and a step that did not run as asked have an `outcome`: `word`, such as "Denied" or "Not allowed in this mode", and sometimes a `reason`. That is what the person wrote, what they answered, or the `forPerson` text of your policy. The policy's `message` is written for the model and is never in it. An open request has `refusal` while the last answer was not accepted.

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

`/ansi` returns styled text spans.

### Lists of conversations

`/threads` says what a list shows about a conversation. Take the facts from the log once, on the server or in the open chat, and send them with the list.

```ts
import { stateWord, threadFacts, threadLine, threadState } from "@keel-kit/chat-state/threads"

const thread = { key, title, updatedAt, unseen, ...threadFacts(transcript), phase: session.phase }
threadState(thread) // "needs_input", "working", "stopped", "interrupted", "limit", "failed", "new_answer" or undefined
threadLine(thread)  // labels to join with " · ": "Correcting the figures · 2 of 4", "Stopped · 2 of 4 done"
```

`steps` comes from the list the assistant writes with `stepsTool`. Without it the line is the word alone. The calls that write that list have no row in the chat. A session manager knows phases that the log does not hold, so put its `phase` in when you have one. `ThreadFactsSchema` checks the facts on the wire. A tool that goes on in the background after its answer does not count as working.

### Go on after an early end

`continues` is there when the last answer was stopped, was interrupted or met a limit, and no other message is on its way. It is the client id of the message that goes on.

```ts
await store.continue(format(msg(chatCopy, "continue")), thread.continues)
```

This sends an ordinary message. The id comes from the answer that ended, so two taps, two tabs or a retry go on once. In the open chat, leave the id out. For a limit, raise it first. A turn row has the `ending`, and `continues` when this may be offered on it.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run the three conformance functions under `/testing` with a contract-kit runner. Memory implementations live in `/testing/chat-transport`, `/testing/thread-source` and `/testing/draft-store`.

## Lessons

Keep the optimistic client id when the prompt lands. The store increments `localSendCount` when it adds a new outgoing prompt to the outbox. Retries and replay leave the count unchanged. A request can close on another device before the local response arrives, so only the log closes a card.

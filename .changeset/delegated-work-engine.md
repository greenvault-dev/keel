---
"@keel-kit/agent-messages": minor
"@keel-kit/agent-sessions": minor
"@keel-kit/agent-claude-wire": minor
"@keel-kit/agent-claude-cli": minor
"@keel-kit/agent-claude-sdk": minor
"@keel-kit/agent-codex": patch
---

Keep a conversation whole through a stop, a limit and a crash, and read messages while the assistant works.

- **agent-messages** stores the assistant's message before its tools run and each result right after its call. A call whose result was lost is closed through the tool's `recover` or as unknown when the next message arrives, and never runs again. Conversations stored by earlier versions go on.
- **agent-messages** exports `NOT_RUN`, the result of a call that a stop kept from running, so that it can be told from a refusal.
- **agent-messages** reads messages sent during an answer between two steps and after the last one. A message with its own `tools` or `systemPromptAppend` waits for a turn of its own. `withdraw` takes back what waits.
- A refused step and too many rounds of tools end the turn with the reason `limit`. The text "Budget refused" and its notice are gone: read `endingOf` or the turn's `reason`.
- **agent-sessions** gives back every waiting message as `withdrawn` before an interrupt, on any backend, and on stop and shutdown. A crash and a planned shutdown during an answer read as `interrupted`, a person's stop as `stopped`. `endUnfinished({ log, keys, sinkFor })` replaces the recipe in the README.
- **agent-claude-cli** shows a queued message at once, takes it back with `withdraw` and no longer sends the next one after an interrupt.
- Both Claude backends pass the `callId` of the model's call to in-process tools and announce `callIds`. A turn that ends at `maxTurns` has the reason `limit`, and one whose engine crashed the reason `lost`.
- A call that a stop or a crash cut off while it may have run ends as `lost`, on every backend and in `endUnfinished`. Both Claude backends wrote `failed` for it after a crash. **agent-messages** writes the recorded result to the chat once `recover` has found it. The ID of a tool item there is now the model's ID of the call.

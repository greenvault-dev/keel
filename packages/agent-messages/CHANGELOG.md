# @keel-kit/agent-messages

## 0.1.0

### Minor Changes

- 3ca28cd: Give a chat the modes Read, Auto and, if you ask for it, Full with `standardModes`, or add your own with `byMode`. The session manager enforces them, and the model, effort and mode a person chooses survive a restart. A policy's deny now counts at every risk, and questions always reach the person. A change to one of your modes also counts for a permission question that is already open: the policy judges it again, and refuses an allow that the new mode forbids. An allow given while the change is still being saved waits for it, and counts if the change fails. These modes work on Claude and on the Messages adapter. Codex decides some calls by itself, so a chat there offers Codex's own modes, and a manager with `modes` cannot be created on it. `SessionStore.save` replaces the whole record, which can now hold `settings` and `provisional`; a store must keep both.
  
  A chat now survives a stop or a crash before its first answer. A policy that throws or takes longer than `policyTimeoutMs` (30 seconds unless set) denies one request instead of ending the chat, and Stop works while it is thinking. If the engine rejects a saved model or effort, the chosen mode stays; if it rejects the mode itself, or your app no longer offers it, the chat says so. An answered message on the Messages backend stays marked as sent when its session stops. A message that is refused because the session could not start carries the reason, and the rejected start is logged. When an engine crashes while a message waits, the message goes to the next process.
  
  The Messages adapter asks before every listed tool, and the session's policy answers in place of its own option `policy`. It ends every answer with the complete text, as the contract asks, so a chat opened again shows its earlier answers. A tool name that is too long for the API is named when the session does not start.
- 3ca28cd: One tool works on every backend, whether it returns a string, any JSON value or a list of MCP content blocks. A string or a JSON value reaches the model as text, and a list of content blocks as those blocks. A list of plain values becomes its JSON text. `toolContent` in agent-contract is the shared reading. One image with line breaks, a data URL or missing padding in its base64 is put right, and a block that is not valid becomes a short text without the binary data.
  
  A permission request on the Messages backend offers allow once and deny only, because its cancel did the same as deny.
  
  A turn that someone stops on the Messages backend ends as interrupted, without an error or a notice.
- 1b31b90: Keep a conversation whole through a stop, a limit and a crash, and read messages while the assistant works.
  
  - **agent-messages** stores the assistant's message before its tools run and each result right after its call. A call whose result was lost is closed through the tool's `recover` or as unknown when the next message arrives, and never runs again. Conversations stored by earlier versions go on.
  - **agent-messages** exports `NOT_RUN`, the result of a call that a stop kept from running, so that it can be told from a refusal.
  - **agent-messages** reads messages sent during an answer between two steps and after the last one. A message with its own `tools` or `systemPromptAppend` waits for a turn of its own. `withdraw` takes back what waits.
  - A refused step and too many rounds of tools end the turn with the reason `limit`. The text "Budget refused" and its notice are gone: read `endingOf` or the turn's `reason`.
  - **agent-sessions** gives back every waiting message as `withdrawn` before an interrupt, on any backend, and on stop and shutdown. A crash and a planned shutdown during an answer read as `interrupted`, a person's stop as `stopped`. `endUnfinished({ log, keys, sinkFor })` replaces the recipe in the README.
  - **agent-claude-cli** shows a queued message at once, takes it back with `withdraw` and no longer sends the next one after an interrupt.
  - Both Claude backends pass the `callId` of the model's call to in-process tools and announce `callIds`. A turn that ends at `maxTurns` has the reason `limit`, and one whose engine crashed the reason `lost`.
  - A call that a stop or a crash cut off while it may have run ends as `lost`, on every backend and in `endUnfinished`. Both Claude backends wrote `failed` for it after a crash. **agent-messages** writes the recorded result to the chat once `recover` has found it. The ID of a tool item there is now the model's ID of the call.
- 384e86d: Add a pinned Codex app-server backend, a Messages tool loop, streamed Anthropic calls, model accounting and local ONNX embeddings. Share deny-first tool selectors through agent-contract.
- 5f98b55: A tool of the app learns which turn runs it. `InprocToolContext` has `turnId`, and `promptId` for the item of the message that the turn answers, so a tool can keep where its result came from. The Messages backend gives both and the Agent SDK backend the turn.

### Patch Changes

- aeb9c9a: Share message content conversion and usage aggregation across model calls and agent turns. Use `moneyFromUsd` to convert reported costs into whole micro-units.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [5469af0]
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [aeb9c9a]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [1b31b90]
- Updated dependencies [a221445]
- Updated dependencies [384e86d]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [5f98b55]
- Updated dependencies [5f98b55]
  - @keel-kit/agent-contract@0.1.0
  - @keel-kit/ask@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

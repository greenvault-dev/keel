# @keel-kit/agent-claude-wire

## 0.1.0

### Minor Changes

- 2183668: First release of agent-claude-wire. Claude stream-json vocabulary shared by both Claude backends: frame schemas, fold to events, control builders, tool tables, ASK_LIMITS.
- 3ca28cd: A Claude session offers the engine's permission modes, the strictest first, and reports every change. On the CLI it starts in the mode the person's settings name. The mode without checks needs the new option `unrestricted`. A mode chosen while a plan waits for approval holds for the rest of that answer. A permission question without a reason is now ordinary, so an app's allow and deny policies take effect. With `hostPolicy` in the spec the engine also asks before scheduled prompts, worktree changes, messages to other agents, every web page and resources of connected servers. The CLI adapter then needs `settingSources: []`, so that the person's own rules do not answer for the app. Both adapters rate a request alike.
  
  On the CLI, a question of a subagent stays open when the main answer ends, and your answer reaches the subagent. An interrupt that finds only a subagent at work ends the turn. A spec that cannot start says why.
  
  A chat in a linked folder or one with a very long path can be resumed.
- 3ca28cd: One tool works on every backend, whether it returns a string, any JSON value or a list of MCP content blocks. A string or a JSON value reaches the model as text, and a list of content blocks as those blocks. A list of plain values becomes its JSON text. `toolContent` in agent-contract is the shared reading. One image with line breaks, a data URL or missing padding in its base64 is put right, and a block that is not valid becomes a short text without the binary data.
  
  A permission request on the Messages backend offers allow once and deny only, because its cancel did the same as deny.
  
  A turn that someone stops on the Messages backend ends as interrupted, without an error or a notice.
- 7567f84: Add pinned Claude CLI and API-key SDK backends, shared permission, turn and history handling, disposable linked configuration directories and an offline CLI drift probe.
- 1b31b90: Keep a conversation whole through a stop, a limit and a crash, and read messages while the assistant works.
  
  - **agent-messages** stores the assistant's message before its tools run and each result right after its call. A call whose result was lost is closed through the tool's `recover` or as unknown when the next message arrives, and never runs again. Conversations stored by earlier versions go on.
  - **agent-messages** exports `NOT_RUN`, the result of a call that a stop kept from running, so that it can be told from a refusal.
  - **agent-messages** reads messages sent during an answer between two steps and after the last one. A message with its own `tools` or `systemPromptAppend` waits for a turn of its own. `withdraw` takes back what waits.
  - A refused step and too many rounds of tools end the turn with the reason `limit`. The text "Budget refused" and its notice are gone: read `endingOf` or the turn's `reason`.
  - **agent-sessions** gives back every waiting message as `withdrawn` before an interrupt, on any backend, and on stop and shutdown. A crash and a planned shutdown during an answer read as `interrupted`, a person's stop as `stopped`. `endUnfinished({ log, keys, sinkFor })` replaces the recipe in the README.
  - **agent-claude-cli** shows a queued message at once, takes it back with `withdraw` and no longer sends the next one after an interrupt.
  - Both Claude backends pass the `callId` of the model's call to in-process tools and announce `callIds`. A turn that ends at `maxTurns` has the reason `limit`, and one whose engine crashed the reason `lost`.
  - A call that a stop or a crash cut off while it may have run ends as `lost`, on every backend and in `endUnfinished`. Both Claude backends wrote `failed` for it after a crash. **agent-messages** writes the recorded result to the chat once `recover` has found it. The ID of a tool item there is now the model's ID of the call.
- 2183668: Add process and replay spawners, MCP clients and tool servers for HTTP and stdio, and a shared Claude frame fold with typed controls.

### Patch Changes

- aeb9c9a: Share message content conversion and usage aggregation across model calls and agent turns. Use `moneyFromUsd` to convert reported costs into whole micro-units.
- 384e86d: Add a pinned Codex app-server backend, a Messages tool loop, streamed Anthropic calls, model accounting and local ONNX embeddings. Share deny-first tool selectors through agent-contract.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [5469af0]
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
  - @keel-kit/base@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

# @keel-kit/agent-contract

## 0.1.0

### Minor Changes

- 5469af0: First release of agent-contract: the neutral agent-session vocabulary, the transcript fold in `./transcript`, the model-call shapes in `./messages`, the dispatch wire in `./wire`, and the kits of the backend, messages-client, mcp-client-factory and model-step-meter seams under `./testing`. `scriptedMessagesClient` answers from your own function, for a demo that runs without a model.
  
  - The transcript fold ends what a `session_exited` leaves open: open requests close `expired`, the open turn ends `interrupted` (stop, idle) or `failed` (with the exit message), and unfinished tools end `cancelled`, so a resumed session no longer reads `needs_input` for a request no backend can answer.
  - Backend conformance builds the minted-handle and fork specs it expects refused itself, so a factory may give the excused `mint_handle` and `fork` roles a plain spec; a missing handle in a role's spec is reported as the factory's.
  - `AgentRequestSchema` refuses a question with neither options nor `allowOther`; a send's `meta`, a turn's `context` and enrich data refuse a `__proto__` key at any depth; a send needs at least one content part, and image data must be base64.
  - A `session_ready` that repeats the handle the transcript holds, with no `session_exited` before it, is read as a new session after the app died without writing one: the old turn ends `failed`, its requests `expired` and its tools `cancelled`. `checkEventInvariants` flags a backend that repeats its handle.
  - `AgentCommandSchema`, `SendCommandSchema` and `AgentEventBodySchema` refuse text holding U+0000 or a lone surrogate, which the event log cannot store, so such a send is refused `rejected` instead of losing its prompt item; the backend contract checks it.
  - A send that repeats a clientId is refused `rejected` by the scripted backend and the backend contract, and `checkEventInvariants` flags a second prompt item with one clientId.
  - The scripted backend cuts text deltas between graphemes, never inside a surrogate pair.
  - An optional field set to undefined counts as absent in `StartSpecSchema`, `checkSpec`, the command schemas and `DispatchRequestSchema`.
  - `applyEvents` returns the given transcript when no row lies above its head, and checkSpec's isolation problem names the capability to add.
  - A request a turn leaves open expires when that turn ends, in the fold, so an interrupted permission request no longer leaves the screen in `needs_input`; `checkEventInvariants` flags a `turn_ended` while a request of that turn is open.
  - Backend conformance adds the role `permission_interrupt` (an interrupt while a permission request waits: the request closes before the turn ends, the tool does not run, a later respond is refused `unknown_request`), sends decisions the request did not offer in `permission_allow` (each refused `rejected`), and stops a session before its `session_ready` (exactly one `session_exited`, nothing after it).
  - A refusal that names a property holding U+0000 or a lone surrogate writes it as an escape, so the message itself can be logged; `checkEventInvariants` names the field of a malformed body.
  - A clientId is refused beyond event-log's key bound (`MAX_NAME_BYTES`, 1,024 bytes in UTF-8).
  - `MINIMAL_CAPABILITIES`: the least a backend announces, to spread its own fields over.
  - `recordedMessagesClient` takes `untilAbort` on a fixture: its chunks, then a wait until the signal aborts, ending `aborted`.
- aeb9c9a: Share message content conversion and usage aggregation across model calls and agent turns. Use `moneyFromUsd` to convert reported costs into whole micro-units.
- 3ca28cd: Mark a tool with `askFirst` when a person should confirm it. `Capabilities.hostPolicy` says that a host's own modes can hold on an engine, `StartSpec.hostPolicy` asks the engine for that, and the notice kind `mode_not_offered` reports that the mode set for a chat is not available and another one holds. A `request_open` with `by: "policy"` was already answered by the host's policy, and the transcript marks it `unasked`. An in-process tool's name may only have letters, digits, `_` and `-`; `checkSpec` names a tool that breaks the rule. For a field that takes several forms, such as `settingSources`, it lists all of them when the value fits none. A request marked `subagent` may stay open when its turn ends, because its agent goes on.
- 3ca28cd: One tool works on every backend, whether it returns a string, any JSON value or a list of MCP content blocks. A string or a JSON value reaches the model as text, and a list of content blocks as those blocks. A list of plain values becomes its JSON text. `toolContent` in agent-contract is the shared reading. One image with line breaks, a data URL or missing padding in its base64 is put right, and a block that is not valid becomes a short text without the binary data.
  
  A permission request on the Messages backend offers allow once and deny only, because its cancel did the same as deny.
  
  A turn that someone stops on the Messages backend ends as interrupted, without an error or a notice.
- 1b31b90: Say how an answer ended, and let a tool account for a call whose result was lost.
  
  - `turn_ended` takes a `reason`, `limit` or `lost`, and `endingOf` in `./transcript` reads the last answer as `stopped`, `interrupted`, `limit` or `failed`. Older logs read the same way.
  - An in-process tool can get a `callId`, which stays the same when the host dies and the call is looked at again. With `recover` it returns the result it recorded for that call. Keel never runs a lost call again. `lostCallResult` tells the assistant that the outcome is unknown when no tool can answer. `Capabilities.callIds` and `recoversCalls` say what a backend does.
  - `stepsTool` lets the assistant write down the steps of a longer job, and `stepsOf` reads the current list from the transcript. `isStepsCall` recognises its calls on every backend, and `callsTool` does the same for any tool of the app.
  - An interrupt closes every message that still waits as `withdrawn`, so a stop no longer starts the next answer. A backend that steers may hold a message until the running step is over and then closes it `steered`.
  - Backend conformance adds the roles `interrupt_waiting` and `recover_call`, and checks the ending of a stopped and of a crashed answer. The scripted backend plays all of it, with `readsBetweenSteps` for messages read between steps.
  - A message that brings its own `tools` or `systemPromptAppend` is never steered into a running turn. A withdrawn message can be sent again under its clientId, and `byClientId` then names the new one. The scripted Messages client takes the last text of a message as the prompt, also behind the results of tools.
  - A call that was cut off while it may have run ends `cancelled` with `lost: true`, in `item_final` and in the transcript. When its recorded result is found, a second `item_final` with `lost` says so, and the item becomes `completed` or `failed`. `neverRan` tells such a call from one that never began. `recover_call` checks that the found result reaches the chat. A stored end without `lost` reads as before.
- 384e86d: Add a pinned Codex app-server backend, a Messages tool loop, streamed Anthropic calls, model accounting and local ONNX embeddings. Share deny-first tool selectors through agent-contract.
- 5f98b55: Give an in-process tool a `title`, such as "Send order", for people to read. The session manager puts it on the tool's calls and questions as `ToolCall.title` and drops a title from anywhere else. The input of a Codex call no longer carries the engine's own bookkeeping fields, and a question about a command or a file names it.
  
  A policy that denies can give the person its own reason with `forPerson`, beside the `message` for the model. The chat shows it under the name of the step.
- 5f98b55: A tool of the app learns which turn runs it. `InprocToolContext` has `turnId`, and `promptId` for the item of the message that the turn answers, so a tool can keep where its result came from. The Messages backend gives both and the Agent SDK backend the turn.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [3ca28cd]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [2183668]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [384e86d]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/event-log@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

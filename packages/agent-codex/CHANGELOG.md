# @keel-kit/agent-codex

## 0.1.0

### Minor Changes

- 3ca28cd: Offer Codex's own modes (`plan`, `read-only`, `auto` and, with `unrestricted`, `full-access`), change them while a session runs and follow changes made elsewhere. A session without a mode now starts with the person's own Codex settings in place of a fixed on-request approval and read-only sandbox. An empty configuration still starts read-only. A spec or settings that would give full access start in `auto`, or in `read-only` when the person's workspace is the whole disk, and emit a `mode_not_offered` notice, unless the app sets `unrestricted`. A connected server's tool now asks the person where it was refused before, with allow once and deny, and its item carries the tool's own name and input. A tool without an end gets one when its turn is interrupted. A model the app no longer lists gives way to the first listed one. `readHistory` answers `not_found` for a thread without a turn. A spec that cannot start says why.
- 384e86d: Add a pinned Codex app-server backend, a Messages tool loop, streamed Anthropic calls, model accounting and local ONNX embeddings. Share deny-first tool selectors through agent-contract.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.
- 5f98b55: Give an in-process tool a `title`, such as "Send order", for people to read. The session manager puts it on the tool's calls and questions as `ToolCall.title` and drops a title from anywhere else. The input of a Codex call no longer carries the engine's own bookkeeping fields, and a question about a command or a file names it.
  
  A policy that denies can give the person its own reason with `forPerson`, beside the `message` for the model. The chat shows it under the name of the step.

### Patch Changes

- 1b31b90: Keep a conversation whole through a stop, a limit and a crash, and read messages while the assistant works.
  
  - **agent-messages** stores the assistant's message before its tools run and each result right after its call. A call whose result was lost is closed through the tool's `recover` or as unknown when the next message arrives, and never runs again. Conversations stored by earlier versions go on.
  - **agent-messages** exports `NOT_RUN`, the result of a call that a stop kept from running, so that it can be told from a refusal.
  - **agent-messages** reads messages sent during an answer between two steps and after the last one. A message with its own `tools` or `systemPromptAppend` waits for a turn of its own. `withdraw` takes back what waits.
  - A refused step and too many rounds of tools end the turn with the reason `limit`. The text "Budget refused" and its notice are gone: read `endingOf` or the turn's `reason`.
  - **agent-sessions** gives back every waiting message as `withdrawn` before an interrupt, on any backend, and on stop and shutdown. A crash and a planned shutdown during an answer read as `interrupted`, a person's stop as `stopped`. `endUnfinished({ log, keys, sinkFor })` replaces the recipe in the README.
  - **agent-claude-cli** shows a queued message at once, takes it back with `withdraw` and no longer sends the next one after an interrupt.
  - Both Claude backends pass the `callId` of the model's call to in-process tools and announce `callIds`. A turn that ends at `maxTurns` has the reason `limit`, and one whose engine crashed the reason `lost`.
  - A call that a stop or a crash cut off while it may have run ends as `lost`, on every backend and in `endUnfinished`. Both Claude backends wrote `failed` for it after a crash. **agent-messages** writes the recorded result to the chat once `recover` has found it. The ID of a tool item there is now the model's ID of the call.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [5469af0]
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [aeb9c9a]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [5469af0]
- Updated dependencies [1b31b90]
- Updated dependencies [a221445]
- Updated dependencies [384e86d]
- Updated dependencies [aeb9c9a]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [7567f84]
- Updated dependencies [2183668]
- Updated dependencies [5469af0]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [2183668]
- Updated dependencies [5469af0]
- Updated dependencies [68a0f80]
- Updated dependencies [5f98b55]
- Updated dependencies [5f98b55]
  - @keel-kit/agent-contract@0.1.0
  - @keel-kit/agent-stdio@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/cli-pin@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/proc@0.1.0
  - @keel-kit/log@0.1.0

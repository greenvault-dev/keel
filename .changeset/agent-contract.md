---
"@keel-kit/agent-contract": minor
---

First release of agent-contract: the neutral agent-session vocabulary, the transcript fold in `./transcript`, the model-call shapes in `./messages`, the dispatch wire in `./wire`, and the kits of the backend, messages-client, mcp-client-factory and model-step-meter seams under `./testing`. `scriptedMessagesClient` answers from your own function, for a demo that runs without a model.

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

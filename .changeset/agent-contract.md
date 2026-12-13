---
"@keel-kit/agent-contract": minor
---

First release of agent-contract: the neutral agent-session vocabulary, the transcript fold in `./transcript`, the model-call shapes in `./messages`, the dispatch wire in `./wire`, and the kits of the backend, messages-client, mcp-client-factory and model-step-meter seams under `./testing`.

- The transcript fold ends what a `session_exited` leaves open: open requests close `expired`, the open turn ends `interrupted` (stop, idle) or `failed` (with the exit message), and unfinished tools end `cancelled`, so a resumed session no longer reads `needs_input` for a request no backend can answer.
- Backend conformance builds the minted-handle and fork specs it expects refused itself, so a factory may give the excused `mint_handle` and `fork` roles a plain spec; a missing handle in a role's spec is reported as the factory's.
- `AgentRequestSchema` refuses a question with neither options nor `allowOther`; a send's `meta`, a turn's `context` and enrich data refuse a `__proto__` key at any depth; a send needs at least one content part, and image data must be base64.

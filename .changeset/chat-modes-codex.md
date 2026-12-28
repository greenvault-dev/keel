---
"@keel-kit/agent-codex": minor
---

Offer Codex's own modes (`plan`, `read-only`, `auto` and, with `unrestricted`, `full-access`), change them while a session runs and follow changes made elsewhere. A session without a mode now starts with the person's own Codex settings in place of a fixed on-request approval and read-only sandbox. An empty configuration still starts read-only. A spec or settings that would give full access start in `auto`, or in `read-only` when the person's workspace is the whole disk, and emit a `mode_not_offered` notice, unless the app sets `unrestricted`. A connected server's tool now asks the person where it was refused before, with allow once and deny, and its item carries the tool's own name and input. A tool without an end gets one when its turn is interrupted. A model the app no longer lists gives way to the first listed one. `readHistory` answers `not_found` for a thread without a turn. A spec that cannot start says why.

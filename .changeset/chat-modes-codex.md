---
"@keel-kit/agent-codex": minor
---

Offer Codex's own modes (`read-only`, `auto`, `plan` and, with `unrestricted`, `full-access`), change them while a session runs and follow changes made elsewhere. A session without a mode now starts with the person's own Codex settings in place of a fixed on-request approval and read-only sandbox. An empty configuration still starts read-only. A spec or settings that would give full access start in `auto` and emit a `mode_not_offered` notice, unless the app sets `unrestricted`.

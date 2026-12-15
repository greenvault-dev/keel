---
"@keel-kit/event-log-postgres": patch
---

Report a denied entry or producer insert as an InvariantError with the original database error as its cause, just like a denied head insert.

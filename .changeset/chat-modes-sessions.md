---
"@keel-kit/agent-sessions": minor
"@keel-kit/agent-messages": minor
---

Give a chat the modes Read, Auto and Full with `standardModes`, or add your own with `byMode`. The session manager enforces them, and the model, effort and mode a person chooses survive a restart. A policy's deny now counts at every risk, and questions always reach the person. `SessionStore.save` replaces the whole record.

The Messages adapter no longer takes a `policy`. It asks before every listed tool, and the session's policy answers. It now ends every answer with the complete text, as the contract asks, so a chat opened again shows its earlier answers.

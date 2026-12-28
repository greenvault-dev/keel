---
"@keel-kit/agent-sessions": minor
"@keel-kit/agent-messages": minor
---

Give a chat the modes Read, Auto and Full with `standardModes`, or add your own with `byMode`. The session manager enforces them, and the model, effort and mode a person chooses survive a restart. A policy's deny now counts at every risk, and questions always reach the person. `SessionStore.save` replaces the whole record, which can now hold `settings` and `provisional`; a store must keep both.

A chat now survives a stop or a crash before its first answer. A policy that throws denies one request instead of ending the chat.

The Messages adapter no longer takes a `policy`. It asks before every listed tool, and the session's policy answers. It now ends every answer with the complete text, as the contract asks, so a chat opened again shows its earlier answers.

---
"@keel-kit/agent-sessions": minor
"@keel-kit/agent-messages": minor
---

Give a chat the modes Read, Auto and, if you ask for it, Full with `standardModes`, or add your own with `byMode`. The session manager enforces them, and the model, effort and mode a person chooses survive a restart. A policy's deny now counts at every risk, and questions always reach the person. A change to one of your modes also counts for a permission question that is already open: the policy judges it again, and refuses an allow that the new mode forbids. An allow given while the change is still being saved waits for it, and counts if the change fails. These modes work on Claude and on the Messages adapter. Codex decides some calls by itself, so a chat there offers Codex's own modes, and a manager with `modes` cannot be created on it. `SessionStore.save` replaces the whole record, which can now hold `settings` and `provisional`; a store must keep both.

A chat now survives a stop or a crash before its first answer. A policy that throws or takes longer than `policyTimeoutMs` (30 seconds unless set) denies one request instead of ending the chat, and Stop works while it is thinking. If the engine rejects a saved model or effort, the chosen mode stays; if it rejects the mode itself, or your app no longer offers it, the chat says so. An answered message on the Messages backend stays marked as sent when its session stops. A message that is refused because the session could not start carries the reason, and the rejected start is logged. When an engine crashes while a message waits, the message goes to the next process.

The Messages adapter asks before every listed tool, and the session's policy answers in place of its own option `policy`. It ends every answer with the complete text, as the contract asks, so a chat opened again shows its earlier answers. A tool name that is too long for the API is named when the session does not start.

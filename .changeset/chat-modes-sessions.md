---
"@keel-kit/agent-sessions": minor
"@keel-kit/agent-messages": minor
---

Give a chat the modes Read, Auto and, if you ask for it, Full with `standardModes`, or add your own with `byMode`. The session manager enforces them, and the model, effort and mode a person chooses survive a restart. A policy's deny now counts at every risk, and questions always reach the person. A change to one of your modes also counts for a permission question that is already open: the policy judges it again, and an allow that the new mode forbids is refused, also while the change is still being saved. `SessionStore.save` replaces the whole record, which can now hold `settings` and `provisional`; a store must keep both.

A chat now survives a stop or a crash before its first answer. A policy that throws or takes longer than `policyTimeoutMs` (30 seconds unless set) denies one request instead of ending the chat, and Stop works while it is thinking. If the engine rejects a saved model or effort, the chosen mode stays; if it rejects the mode itself, or your app no longer offers it, the chat says so. An answered message on the Messages backend is no longer marked as not sent when its session stops. A message that is refused because the session could not start carries the reason, and the rejected start is logged. A chat no longer stays at work for good when its engine crashes while a message waits; the message goes to the next process.

The Messages adapter no longer takes a `policy`. It asks before every listed tool, and the session's policy answers. It now ends every answer with the complete text, as the contract asks, so a chat opened again shows its earlier answers. A tool name that is too long for the API is named when the session does not start.

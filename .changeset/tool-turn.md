---
"@keel-kit/agent-contract": minor
"@keel-kit/agent-messages": minor
"@keel-kit/agent-claude-sdk": minor
---

A tool of the app learns which turn runs it. `InprocToolContext` has `turnId`, and `promptId` for the item of the message that the turn answers, so a tool can keep where its result came from. The Messages backend gives both and the Agent SDK backend the turn.

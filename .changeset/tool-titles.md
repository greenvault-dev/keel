---
"@keel-kit/agent-contract": minor
"@keel-kit/agent-sessions": minor
"@keel-kit/agent-codex": minor
---

Give an in-process tool a `title`, such as "Send order", for people to read. The session manager puts it on the tool's calls and questions as `ToolCall.title` and drops a title from anywhere else. The input of a Codex call no longer carries the engine's own bookkeeping fields, and a question about a command or a file names it.

A policy that denies can give the person its own reason with `forPerson`, beside the `message` for the model. The chat shows it under the name of the step.

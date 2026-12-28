---
"@keel-kit/agent-contract": minor
"@keel-kit/mcp-kit": minor
"@keel-kit/agent-messages": minor
"@keel-kit/agent-claude-wire": minor
---

One tool works on every backend, whether it returns a string, any JSON value or a list of MCP content blocks. Through `serveInprocTools`, a tool that returned a string ran and was then reported as failed. On the Messages backend, a list of content blocks now reaches the model as text and images in place of its JSON text. On Claude Code, a list of plain values reaches the model as its JSON text. `toolContent` in agent-contract is the shared reading.

A permission request on the Messages backend offers allow once and deny only, because its cancel did the same as deny.

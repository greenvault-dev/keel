---
"@keel-kit/agent-contract": minor
"@keel-kit/mcp-kit": minor
"@keel-kit/agent-messages": minor
"@keel-kit/agent-claude-wire": minor
---

One tool works on every backend, whether it returns a string, any JSON value or a list of MCP content blocks. A string or a JSON value reaches the model as text, and a list of content blocks as those blocks. A list of plain values becomes its JSON text. `toolContent` in agent-contract is the shared reading. One image with line breaks, a data URL or missing padding in its base64 is put right, and a block that is not valid becomes a short text without the binary data.

A permission request on the Messages backend offers allow once and deny only, because its cancel did the same as deny.

A turn that someone stops on the Messages backend ends as interrupted, without an error or a notice.

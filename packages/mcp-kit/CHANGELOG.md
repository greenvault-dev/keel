# @keel-kit/mcp-kit

## 0.1.0

### Minor Changes

- 3ca28cd: Mark served tools of family `read` and `search` with the standard `readOnlyHint`, so that an engine can run them without a question. A tool with `askFirst` does not get it.
- 3ca28cd: One tool works on every backend, whether it returns a string, any JSON value or a list of MCP content blocks. A string or a JSON value reaches the model as text, and a list of content blocks as those blocks. A list of plain values becomes its JSON text. `toolContent` in agent-contract is the shared reading. One image with line breaks, a data URL or missing padding in its base64 is put right, and a block that is not valid becomes a short text without the binary data.
  
  A permission request on the Messages backend offers allow once and deny only, because its cancel did the same as deny.
  
  A turn that someone stops on the Messages backend ends as interrupted, without an error or a notice.
- 2183668: First release of mcp-kit. MCP client factory (stdio, http) implementing McpClientFactory, serveInprocTools over Streamable HTTP or stdio, stdio exit-on-EOF watchdog.
- 2183668: Add process and replay spawners, MCP clients and tool servers for HTTP and stdio, and a shared Claude frame fold with typed controls.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [5469af0]
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [aeb9c9a]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [1b31b90]
- Updated dependencies [a221445]
- Updated dependencies [384e86d]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [2183668]
- Updated dependencies [5469af0]
- Updated dependencies [5f98b55]
- Updated dependencies [5f98b55]
  - @keel-kit/agent-contract@0.1.0
  - @keel-kit/agent-stdio@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0

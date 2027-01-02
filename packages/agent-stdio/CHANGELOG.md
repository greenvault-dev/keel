# @keel-kit/agent-stdio

## 0.1.0

### Minor Changes

- 2183668: First release of agent-stdio. Process seam for CLI backends: Spawner over proc, NDJSON framing, correlator, child environment builder, ChildFs, ConfigDirs.
- 7567f84: Add pinned Claude CLI and API-key SDK backends, shared permission, turn and history handling, disposable linked configuration directories and an offline CLI drift probe.
- 2183668: Add process and replay spawners, MCP clients and tool servers for HTTP and stdio, and a shared Claude frame fold with typed controls.

### Patch Changes

- 3ca28cd: `spawnerChildFs` rejects with the system's error code, so that a missing folder can be told from one that cannot be read.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [aeb9c9a]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [1b31b90]
- Updated dependencies [a221445]
- Updated dependencies [384e86d]
- Updated dependencies [aeb9c9a]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [7567f84]
- Updated dependencies [5469af0]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [5f98b55]
- Updated dependencies [5f98b55]
  - @keel-kit/agent-contract@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/proc@0.1.0
  - @keel-kit/log@0.1.0

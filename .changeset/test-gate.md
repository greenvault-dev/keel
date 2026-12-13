---
"@keel-kit/test-gate": minor
---

First release of test-gate: the `keel-test-gate` bin runs a full test command under a lock shared by every clone and worktree of a repository (or a named or machine-wide lock), through proc's group spawn, with signal forwarding and a nested-run bypass; `pickWorkers` sizes workers from idle cores; `./vitest` adds `resolveWorkers`, `ciTimeouts`, `useSweptTmp`, `tempDir` and `gateDefaults`.

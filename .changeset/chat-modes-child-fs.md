---
"@keel-kit/agent-stdio": patch
---

`spawnerChildFs` rejects with the system's error code, so that a missing folder can be told from one that cannot be read.

---
"@keel-kit/consumer-check": patch
---

`no-local-links` no longer reports an importer's `workspace:` dependency that pnpm links to a member inside the
repository, so a workspace that holds scoped packages of its own passes. A `workspace:` dependency linked to a
folder outside the repository, and every other `link:`, `file:` or `portal:` entry, is still a finding.

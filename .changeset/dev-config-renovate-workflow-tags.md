---
"@keel-kit/dev-config": patch
---

`renovate.json` reads the version of keel's reusable workflows from the tags of `@keel-kit/ci-workflows`, so
Renovate can update a pinned call whose version comment is the full tag.

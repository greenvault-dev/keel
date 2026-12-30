---
"@keel-kit/pg-test": minor
"@keel-kit/discovery": patch
---

Add keel-pg-run for local suites that share a pinned Postgres server across worktrees. It hands each command the selected port and admin URL and stops the server after the last holder exits, preserving the container and data.

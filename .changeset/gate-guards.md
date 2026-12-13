---
"@keel-kit/toolkit-check": minor
---

keel's gate, `pnpm check`, now ends with keel-guard and keel-check, the guards steps CI runs after it, in the
same order. Both are repository-wide, so they run with `--changed` too, and `--step keel-guard` and
`--step keel-check` run them alone. keel-guard needs no secret: without leak terms it runs the generic rules,
as in CI.

---
"@keel-kit/ci-workflows": minor
---

First release of ci-workflows, the private package that versions keel's reusable workflows. node-gate gates
pnpm repositories: scripts and floor legs given one command per line (a line naming two scripts fails), optional
Postgres from a digest-pinned image with settings and `{{port}}` environment, squawk, shell checks, image smoke
builds that never push, the guards, and one aggregate `gate` job. uv-gate does the same for uv projects. renovate
runs Renovate as a GitHub App from a caller's schedule, or by hand, with the token scoped to the listed
repositories. keel's release workflow starts by hand: it opens the version pull request, publishes the
leak-scanned tarballs with provenance through OIDC, or publishes a `pr-<N>` snapshot of a pull request labelled
`snapshot`, building the pull request in a job without secrets or `id-token`. `changeset-check` fails a workflow
change that has no changeset naming the package. The squawk fixture waives the one rule that bans `CONCURRENTLY`
inside a transaction, because keel's squawk configuration assumes one (pg-kit's migration runner) and the package's `db-fixture` script
applies the fixture with psql outside a transaction.

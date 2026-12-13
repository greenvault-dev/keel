---
"@keel-kit/ci-workflows": minor
---

First release of ci-workflows, the private package that versions keel's reusable workflows. node-gate gates
pnpm repositories: scripts and floor legs given one command per line (a line naming two scripts fails), optional
Postgres from a digest-pinned image with a named database and password, settings and `{{port}}` environment,
`$` lines for commands that are no package script, squawk (optionally only on the migrations a pull request
changes, with a config and rule exclusions), shell checks at a chosen shellcheck severity, image smoke builds that
never push (one leg per Dockerfile so shared stages build once, several runs per image, and hardening docker run
options from a fixed list), the guards, runner labels for check, image and bookkeeping jobs, and one aggregate
`gate` job. uv-gate does the same for uv projects. renovate
runs Renovate as a GitHub App from a caller's schedule, or by hand, with the token scoped to the listed
repositories. keel's release workflow starts by hand: it opens the version pull request, publishes the
leak-scanned tarballs with provenance through OIDC, or publishes a `pr-<N>` snapshot of a pull request labelled
`snapshot`, building the pull request in a job without secrets or `id-token`. `changeset-check` fails a workflow
change that has no changeset naming the package. The squawk fixture waives the one rule that bans `CONCURRENTLY`
inside a transaction, because keel's squawk configuration assumes one (pg-kit's migration runner) and the package's `db-fixture` script
applies the fixture with psql outside a transaction. No step pipes into a reader that can stop before its input
ends (`head`, `grep -q`, `read`): the Postgres step cuts the host port from `docker port`'s captured output, so
under `pipefail` a writer's SIGPIPE can no longer fail it.

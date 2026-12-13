---
"@keel-kit/ci-workflows": minor
---

First release of ci-workflows, the private package that versions keel's reusable workflows. node-gate gates
pnpm repositories: scripts and floor legs given one command per line (a line naming two scripts fails), optional
Postgres from a digest-pinned image with settings and `{{port}}` environment, squawk, shell checks, image smoke
builds that never push, the guards, and one aggregate `gate` job. uv-gate does the same for uv projects. renovate
runs Renovate as a GitHub App, by hand, on keel's schedule or from a caller's schedule, with the token scoped to
the listed repositories. keel's release workflow opens the version pull request on every push to main, publishes
the leak-scanned tarballs with provenance through OIDC when started by hand, and publishes a `pr-<N>` snapshot when
a pull request gets the `snapshot` label, building the pull request in a job without secrets or `id-token`.
`changeset-check` fails a workflow change that has no changeset naming the package.

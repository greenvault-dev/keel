# @keel-kit/ci-workflows

## 0.1.1

### Patch Changes

- 611e583: A release of only some packages passes the toolkit check. The packages that npm already has are packed for the check and not published.
- 2a64ae7: The release check asks npm from outside the repository, where npm answers, and names npm's error while it waits.

## 0.1.0

### Minor Changes

- 5469af0: First release of ci-workflows, the private package that versions keel's reusable workflows. node-gate gates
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
- 68a0f80: Give rehearsal and pull request builds unique prerelease versions on each package’s release line. Verify the packed versions and integrity before use, and pin each package separately in consumer examples.

### Patch Changes

- 943a6d7: Rehearse the first release in a disposable checkout, verify the full install plan and accept intermediate half waves in the dependency graph.
- f685b80: Score a rubric and evaluate its gate, or classify text with a fail-closed verdict. Both operations use the structured caller and its configured model budget. Document the checks that separate a local rehearsal from publication, consumer switches and scheduled updates.
- e446289: The release check waits up to an hour for npm to list the published versions. npm accepts an upload first and lists it minutes later.

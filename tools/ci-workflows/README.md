# @keel-kit/ci-workflows

## Purpose

The reusable GitHub Actions gates for pnpm and uv repositories, the self-run Renovate workflow and keel's
release workflow. It is a private Changesets package: the workflow files carry its version, and its tag
`@keel-kit/ci-workflows@x.y.z` is the version callers pin.

| File (repository root) | What it is |
|---|---|
| `.github/workflows/node-gate.yml` | the gate for pnpm repositories, `on: workflow_call` |
| `.github/workflows/uv-gate.yml` | the gate for uv projects, `on: workflow_call` |
| `.github/workflows/renovate.yml` | self-run Renovate: `on: workflow_call`, and by hand in keel |
| `.github/workflows/release.yml` | keel's own release: the version pull request, snapshots and publishing |

GitHub runs reusable workflows only from a repository's `.github/workflows`, so the files live at the root. This
folder holds the manifest, the tests, the fixtures keel's own CI runs the gates on, and the release helpers in
`release/`: `provenance.sh`, the release's leak-scan config `guard.config.ts`, and `changeset-check.sh`.

## Install

Nothing to install. Call a workflow by commit SHA, with the package tag as the comment:

```yaml
jobs:
  node:
    uses: greenvault-dev/keel/.github/workflows/node-gate.yml@<sha> # @keel-kit/ci-workflows@x.y.z
    with:
      floor-nodes: "22.18.0"
      runs-on: ${{ vars.CI_RUNS_ON || '"ubuntu-24.04"' }}
    secrets:
      leak-terms: ${{ secrets.KEEL_LEAK_TERMS }}
```

The caller owns the triggers: `pull_request`, `merge_group` and a push to `main`, so that main runs fill the
pnpm cache pull requests restore. It passes secrets by name, never with `secrets: inherit`, and declares no path
filter, because a filtered workflow leaves a required check pending. The required check is `<caller job> / gate`;
a caller that needs a check named plain `gate` keeps an aggregate job of its own, as keel does.

For Renovate to update the pins, it needs a rule that reads the version from the package's tags. dev-config's
`renovate.json` carries it; a Renovate config that does not extend that preset adds it itself:

```json
{
  "matchManagers": ["github-actions"],
  "matchDepNames": ["greenvault-dev/keel"],
  "extractVersion": "^@keel-kit/ci-workflows@(?<version>\\d+\\.\\d+\\.\\d+)$"
}
```

## API

### node-gate

Jobs: `plan` (checks the inputs and builds the matrices), `check`, `floor` (one leg per floor), `image-smoke`
(one leg per Dockerfile and context) and `gate`. `gate` needs all of them, is the only job with an `if:`
(`always()`) and fails unless every one succeeded. An empty matrix gets one placeholder leg whose steps all skip;
it runs on the light runner and starts no Postgres. Optional parts switch at step level.

| Input | Default | Meaning |
|---|---|---|
| `working-directory` | `.` | the folder with `package.json` and `pnpm-lock.yaml` |
| `scripts` | `typecheck`, `lint`, `format:check`, `test`, `build`, one per line | one command per line, run as `pnpm run <line>`, split into words and never passed through a shell; a line starting with the word `$` runs the rest through bash; at least one; a line naming two scripts fails |
| `floor-nodes` | empty | space-separated `x.y.z` Node versions, one floor leg each |
| `floor-scripts` | `test` | the commands each floor leg runs, written as in `scripts` |
| `fetch-depth` | `1` | `2` when a script compares HEAD with `HEAD^1`, `0` for the whole history |
| `node-version-file` | `package.json` | where setup-node reads the Node version (devEngines.runtime, or a `.node-version`) |
| `postgres-image` | empty | `name@sha256:<digest>`; starts Postgres as a service for `check` and each floor leg |
| `postgres-db` | `postgres` | the database the service creates on its first start, beside `postgres` |
| `postgres-password` | `postgres` | the superuser's password, a throwaway value rather than a secret |
| `postgres-env` | empty | `KEY=VALUE` lines exported once Postgres is ready; `{{port}}` is its host port |
| `postgres-settings` | empty | `name=value` lines applied with `ALTER SYSTEM`, followed by a restart of the service; list settings take comma-separated elements |
| `db-setup` | empty | lines written as in `scripts`, run after the install and before the scripts, in `check` and on every floor leg |
| `env` | empty | `KEY=VALUE` lines exported to every later step; `{{port}}` as above |
| `squawk` | empty | space-separated globs of migration SQL files, linted with squawk 2.75.0 |
| `squawk-scope` | `all` | `all`, or `changed`: a pull request lints only the matched files it adds or changes, every other event all of them |
| `squawk-config` | empty | a squawk config file; empty lets squawk find `.squawk.toml` |
| `squawk-exclude` | empty | space-separated squawk rules to skip; refused beside a config that lists `excluded_rules` |
| `shell` | empty | space-separated globs of shell scripts: `bash -n` and shellcheck 0.12.0, then each `*.test.sh` runs |
| `shellcheck-severity` | `style` | the lowest severity that fails: `style`, `info`, `warning` or `error`; `off` skips shellcheck only |
| `image-smoke` | empty | JSON `[{file, target?, context?, run?, runs?, docker-args?}]`, built with buildx and the Actions cache, never pushed |
| `guards` | `true` | `keel-guard`, `keel-check` and `pnpm dedupe --check` after the scripts |
| `runs-on` | `"ubuntu-24.04"` | JSON runner label or list for `check` and the floor legs, usually `vars.CI_RUNS_ON` with a fallback |
| `image-runs-on` | empty | JSON runner label or list for the image-smoke legs; empty uses `runs-on` |
| `light-runs-on` | `"ubuntu-24.04"` | JSON runner label or list for `plan`, `gate` and placeholder legs |
| `timeout-minutes` | `15` | for `check`, each floor leg and each image-smoke leg |

The optional secret `leak-terms`, the term list for keel-guard's leak rule, is exported as `KEEL_LEAK_TERMS` to the
keel-guard step only. That step runs after the install; fork pull requests get no secrets. A repository that
scans in a job of its own, before any install, passes no `leak-terms`.

The per-event scope goes into the lines. The caller's expression is evaluated before the call, so
`check ${{ github.event_name == 'pull_request' && '--changed --base HEAD^1' || '' }}` narrows pull requests and
leaves the merge queue and `main` whole.

- **Floor legs** set `pnpm_config_node_version` to the leg's version and install with `--no-runtime`, then fail
  unless `pnpm exec node --version` reports that version. Without `--no-runtime` pnpm would run every script on
  the development Node; without the variable it would check engines against that Node.
- **Lines** are read in full before the first command runs, and no command gets them on stdin, so a command that
  reads stdin cannot swallow the rest. A line that names two of `package.json`'s scripts is the space-separated
  form (`typecheck lint`), which pnpm would run as one script with arguments, so it fails; a word right after a
  flag counts as the flag's value (`check --step test` is one script).
- **`$` lines** cover a command that is no package script: a line whose first word is `$` runs the rest with
  `bash -euo pipefail -c`, in its place among the other lines, so `$ node --test tools/x.test.mjs` or
  `$ bash scripts/check.sh compose.yml` (a script with arguments) runs where it is written. It is still one command
  per line, and it counts toward the at least one. The text is the caller's own shell: an expression the caller
  writes into it is evaluated before the call, so a value a pull request controls (a branch name, a title) never
  belongs in a `$` line.
- **Database setup between scripts**: `db-setup` runs before the scripts in `check` and on every floor leg. A
  repository that builds before it bootstraps, or checks generated files between two migration steps, leaves
  `db-setup` empty and writes those lines into `scripts` at their place (and into `floor-scripts` when the floor
  legs need the database). The lines already run in order, so no further input is needed.
- **Postgres** runs with superuser `postgres`, the password `postgres-password` and the database `postgres-db`
  (both `postgres` by default) on an ephemeral host port. `postgres-db` is a plain name of at most 63 characters,
  and the password holds no spaces; the database `postgres` always exists as well, and `ALTER SYSTEM` runs there. The image must carry a digest, the one `.keel/check.json` lists under `pinnedImages`. Each setting value
  reaches Postgres as a psql variable, never as SQL text. The list settings `shared_preload_libraries`,
  `session_preload_libraries`, `local_preload_libraries`, `search_path` and `temp_tablespaces` take
  comma-separated elements, one literal each; every other value is one literal, commas included. Readiness is
  probed over TCP inside the container, and a server that does not come back within 60 s fails with its last log
  lines. `postgres-env` and `env` values go to `GITHUB_ENV` under a random delimiter; keys starting `GITHUB_`,
  `RUNNER_` or `ACTIONS_` are refused, and `{{port}}`, `postgres-env` or `postgres-settings` without Postgres
  fail.
- **image-smoke**: `file` and `context` are relative to `working-directory`, and `context` defaults to it. The
  entries of one file and context form one leg: its targets build in entry order on one buildx builder, so the
  stages they share build once, and each target reads the Actions cache of all of them and writes its own scope.
  Without `run` the image is only built; an array runs the image with those arguments (`[]` its default command);
  a string runs through the image's `/bin/sh -c`. `runs` is a list of `{run, docker-args?}` for several runs of one
  image. `docker-args` on the entry apply to each of its runs, followed by a run's own. They come from a fixed list
  that only narrows a run: `--read-only`, `--init`, `--security-opt=no-new-privileges` and
  `--env=NAME=VALUE`, and `--NAME=VALUE` for `cap-drop`, `pids-limit`, `memory`, `memory-swap`,
  `memory-reservation`, `cpus`, `tmpfs`, `user`, `workdir`, `ulimit` and `shm-size` (one array element each, so
  `--user=1000:1000`, not `-u 1000:1000`). Every run gets `--rm --network=none` first and no stdin. The cache
  service's token reaches buildx through the job's environment, masked; no image run gets that environment.
- **squawk** with `squawk-scope: changed` compares a pull request's merge commit with `HEAD^1`, its base, so it
  needs `fetch-depth: 2`; a pull request that changes no matched migration skips squawk, while the merge queue and
  `main` lint every match. A glob set that matches no file at all still fails. squawk lets `--exclude` replace a
  config file's `excluded_rules`, so the gate refuses `squawk-exclude` while the config in use lists them: keep the
  rules in one place.
- **shell**: `bash -n` parses every match and every `*.test.sh` runs whatever the severity. shellcheck fails from
  `shellcheck-severity` up; `error` keeps only what is broken, near what `bash -n` alone proves, and `off` skips it.
  Rules to skip go into a `.shellcheckrc` beside the scripts (`disable=SC2016`), which shellcheck reads itself, so
  editors and the gate agree. A script that needs arguments runs from a `$` line in `scripts`.
- **Runners**: `check` and the floor legs use `runs-on`, the image legs `image-runs-on` (or `runs-on`), and `plan`,
  `gate` and the placeholder legs `light-runs-on`, which only read JSON.
- **Timeouts**: `timeout-minutes` bounds `check`, each floor leg and each image leg. The default of 15 suits a
  library; a repository with database tests and cold image builds sets what its slowest job needs (the trial
  consumer set 60), since a timeout that cuts a cold cache build fails every first run.
- **Tools** are release binaries checked against their SHA-256, on Linux x86_64 and aarch64 runners.

### uv-gate

Jobs `check` and `gate`. Python comes from the project's `.python-version`; the install is `uv sync --locked`,
and every tool runs from the project's own lock with `uv run --no-sync`.

| Input | Default | Meaning |
|---|---|---|
| `working-directory` | `.` | the folder with `pyproject.toml`, `uv.lock` and `.python-version` |
| `steps` | `ruff-check ruff-format pytest` | in order: `ruff-check`, `ruff-format` (`--check`), `pytest`, and `ty` (opt-in) |
| `uv-version` | `0.13.12` | the uv release; setup-uv must know its checksum |
| `postgres-image`, `postgres-env`, `postgres-settings`, `env` | empty | as in node-gate |
| `postgres-db`, `postgres-password` | `postgres` | as in node-gate |
| `db-setup` | empty | commands run as `uv run --no-sync <line>` before the steps; a `$` line runs through bash, as in node-gate |
| `runs-on` | `"ubuntu-24.04"` | JSON runner label or list for `check` |
| `light-runs-on` | `"ubuntu-24.04"` | JSON runner label or list for `gate` |
| `timeout-minutes` | `15` | for `check` |

### Beside the gate

A job the gate cannot hold stays a job of the caller's own: one that needs its own daemon or system account,
cleanup that runs `if: always()`, or an artifact upload. Both report to one aggregate job of the caller's, which
is the required check:

```yaml
jobs:
  node:
    uses: greenvault-dev/keel/.github/workflows/node-gate.yml@<sha> # @keel-kit/ci-workflows@x.y.z
    with: { ... }
  containment:
    runs-on: ubuntu-24.04
    steps: [ ... ] # its own setup, an `if: always()` cleanup step and an upload
  gate:
    needs: [node, containment]
    if: always()
    runs-on: ubuntu-24.04
    steps:
      - env:
          NEEDS: ${{ toJSON(needs) }}
        run: jq -e 'to_entries | all(.value.result == "success")' <<< "${NEEDS}"
```

Only the aggregate job carries a job-level `if:`; step-level `if: always()` inside the caller's job is fine.

### Adopting a pinned Postgres image

A repository that copies the image digest into its compose file and docs keeps every copy equal in this order:

1. Add `.keel/check.json` with a `pinnedImages` entry naming the image and every file that carries it (the caller
   workflow among them). `keel-check` then fails when one copy differs or lacks the digest.
2. Turn on `guards` (or run `keel-check` from a `$` line until the other guards fit), so the gate runs that check.
3. Remove the repository's hand-written digest comparison. Until step 2, that comparison stays, as a `$` line.

### renovate

Self-run Renovate 45.30.3, pinned by image digest. It acts as a GitHub App, so its pull requests start the
repository's CI and it may update workflow files. Callers schedule it in their own workflow; in keel it starts by
hand only until the App exists. Each input falls back to its default, so a run without inputs behaves as one with
the defaults. Until the App exists, a run fails at its first step and names the missing secret.

| Input | Default | Meaning |
|---|---|---|
| `global-extends` | `["github>greenvault-dev/keel//packages/dev-config/renovate"]` | JSON list of presets applied before the repository's own config (dev-config's `renovate.json`) |
| `repositories` | empty (the calling repository) | comma-separated `owner/name` list, all of the caller's owner: the App token is scoped to exactly these repositories, and one token covers one owner |
| `log-level` | `info` | Renovate's `LOG_LEVEL` |
| `runs-on` | `"ubuntu-24.04"` | JSON runner label or list |

The secrets `RENOVATE_APP_CLIENT_ID` and `RENOVATE_APP_PRIVATE_KEY` are required. The App needs write access to
contents, pull requests, issues and workflows.

### release (keel only)

It starts by hand only (`workflow_dispatch`, on `main`), and the chosen action runs only its own jobs:

| Action | Job | What it does |
|---|---|---|
| `version-pr` | `version-pr` | opens or updates the Version Packages pull request from the pending changesets; never publishes |
| `publish` | `publish` | releases `main` |
| `snapshot` | `snapshot-build`, `snapshot-publish` | publishes a same-repository pull request into `main` that carries the label `snapshot` under the dist-tag `pr-<N>`, never `latest` |

Its inputs:

| Input | Meaning |
|---|---|
| `action` | `version-pr`, `publish` or `snapshot` |
| `pull-request` | the pull request number, for `snapshot` |

`publish` refuses while changesets are pending. It builds and packs once with `changeset pack`, runs
`check:toolkit --packed-dir` (with the packages it does not release packed beside them) and `keel-guard --tarballs` on those tarballs (together with the tree, which holds the
CHANGELOGs, and `--commits HEAD`, every commit message), publishes exactly them with
`changeset publish --from-pack-dir` and provenance, checks that every version carries a provenance attestation,
and pushes the `<package>@<version>` tags. The scan runs keel-guard through this package with
`release/guard.config.ts`, so it needs nothing at the repository root.

A snapshot crosses a trust boundary. Every job checks that the run is on `main`, so the workflow and the publishing
job always come from `main`. `snapshot-build` checks out the pull request, installs, adds `-pr-<N>.<run-id>.<attempt>` to the calculated target of each changed package, builds
and packs, with no secret, no `id-token`, no cache and a read-only token, and hands the pack over as an artifact.
`snapshot-publish` runs `main`'s code only: `provenance.sh snapshot-check` refuses any version that is not a
`pr-<N>` snapshot of this exact run and attempt (rerun both jobs together), any tarball path outside `packages/`
and any tarball whose manifest names another package or version; `main`'s scanner then scans the tarballs and the
pull request's commit messages, and each tarball is published with `--tag pr-<N>`.

`publish` and `snapshot-publish` run in the protected environment `release` and publish through OIDC only:
`release/provenance.sh preflight` fails when no OIDC token can be requested or any npm token is present, and
`provenance.sh verify` accepts a version only when the registry answers with an attestation object. Until the
release App exists, `version-pr` fails at its first step and names the missing secret.

### First release rehearsal

Run `pnpm trial` from the repository root with Git, Bash, jq, npm and the workspace toolchain available. It works on a disposable copy of the current commit. It uses registry reads for dependencies and published API baselines. It leaves the source checkout, tags and registries untouched.

The rehearsal applies pending changesets with calculated versions and a shared `-dev.<milliseconds>.r<random>` suffix, refreshes the lockfile, repeats a frozen install, builds and packs once. The suffix distinguishes concurrent builds of the same commit. The resulting package versions can differ because each package has its own release line. It compares the planned package names and versions with every public workspace member, runs the toolkit checks against that pack and installs the tarballs together in a fresh npm consumer with lifecycle scripts disabled. The printed folder holds `plan.tsv` and the installed consumer. This completeness check is specific to the first release. Later releases can legitimately affect a subset.

Only supply `KEEL_LEAK_TERMS` in a trusted checkout. It enables the release scan over the versioned tree, generated changelogs, local rehearsal commit and tarballs. The real release job separately scans the full commit history. The rehearsal cannot verify registry access or attestations.

Before starting a release, confirm each of these with the release owner.

1. Review the plan, public scope, package ownership, versions, changelogs, consumer results and disclosure scan.
2. Configure the release App with access to this repository and its contents and pull requests. Set `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` as repository secrets.
3. Protect the `release` environment and restrict it to `main`. Confirm a trusted publisher for every planned package bound to this repository, `release.yml` and that environment. Resolve any first-package registration requirements before attempting the batch. Keep token fallback disabled.
4. After the release decision, use `version-pr`, review the generated changes and require green checks before merging. Verify the resulting versions against the plan. Start `publish` separately from that reviewed commit on `main` and verify attestations and tags. A snapshot also writes to the registry.

### After the rehearsal

Use `targets.tsv` to review the intended stable releases. Use `plan.tsv` for installations. The latter records each exact prerelease and tarball path. The stable publish job rejects prereleases and unversioned placeholders. The release helper checks tarball manifests and SHA-256 integrity against the pack plan.

Keep the local `receipt.json` beside `plan.tsv` and the installed consumer. The receipt is written after the installed versions match. Its `revision` identifies the original rehearsed commit. It also records the build suffix and each package’s exact version, tarball path and integrity. To repeat an installation, keep the original directory layout with `release/` and `consumer/`. In a disposable copy of `consumer/` run `npm ci --ignore-scripts --no-audit --no-fund` using the saved lockfile. A fresh rehearsal creates a different build. Require `localDisclosureScan` to read `passed`. A value of `not-run` leaves that check outstanding. A local rehearsal cannot confirm App permissions, trusted publisher registration, the OIDC exchange or registry provenance. Keep publication, including snapshots, behind a separate release decision.

If publication stops partway through, hold all consumer switches and scheduled updates. Compare each planned name and version against the registry, attestations and tags. Record missing or mismatched entries and resolve them with the release owner before any retry. Keep token fallback disabled.

The trial verifies local tarballs. Its file references and missing adoption record should fail consumer policy. Keep those checks intact. After the first verified release, confirm a clean installation of the exact versions with the consumer's normal release delay and trust policy. Use the [consumer checks](../../packages/consumer-check/README.md) and exercise the installed package before switching one boundary at a time. Keep a working revision and lockfile available for rollback.

Reusable workflows ship through Git. The receipt records `expectedWorkflowTag` from the versioned workflow manifest. After release, use a fresh checkout with tags at the reviewed version commit. Set `EXPECTED_TAG` to the recorded value and verify both the version and the target before pinning any caller. A missing tag or a mismatch blocks the switch. Use the verified commit SHA with the tag as the comment.

```sh
set -e
tag=$(jq -r '.name + "@" + .version' tools/ci-workflows/package.json)
test "$tag" = "${EXPECTED_TAG:?Use the tag from the rehearsal record}"
test "$(git rev-parse --verify "refs/tags/$tag^{commit}")" = "$(git rev-parse HEAD)"
```

Enable Renovate separately. Confirm the [Renovate App permissions](#renovate) and repository list, then obtain approval for a manual run on the intended repository. The run can open pull requests. Verify their scope, pins and triggered checks before proposing a schedule. Leave scheduling off if permissions, provenance or checks are unresolved.

## Seams

The caller's package scripts and `pyproject.toml`, the lines of its inputs, explicitly passed secrets and runner
labels (`runs-on`). Nothing is read from the caller's environment implicitly.

## Testing

`test/workflows.test.ts` reads the four workflow files and holds them to their rules: only the aggregate `gate`
of a gate has an `if:`, and it needs every other job; the designed inputs and defaults of both gates; no
expression inside a `run:`; secrets only on single steps, the leak terms only on the scanning steps; no
inherited secrets and no persisted checkout credentials; every action pinned by SHA with a version comment,
through consumer-check's `checkActionPins`; one checksum check per download; the Postgres steps identical in
the three jobs that carry them; renovate's triggers, fallbacks and token scope; the release's triggers, its trust
boundary (pull-request code never in a job with `id-token`, secrets or the environment), the order of its checks
and that every command it calls is installed; and this README's inputs, defaults and tool versions.

`test/steps.test.ts` runs the shell of the steps with bash, as a runner does, with stand-ins for pnpm, uv, docker
and sleep: the plan's matrices and refusals (image legs per file, docker-args outside the list), the Postgres
settings, names, probe and port, the exported environment, the line runners (every line runs, `$` lines through
bash in their place, the space-separated form fails), squawk's file selection on scratch git repositories (scope,
config and exclusions), the shell steps' parsing, severity and tests, the image build order and cache scopes, the
image runs and their options, uv-gate's steps and db-setup, renovate's repository list and the snapshot publish
loop.

`release/provenance.test.sh` and `release/changeset-check.test.sh` cover the release helpers with a fake npm and
a scratch repository; keel's CI runs them through node-gate's `shell` input.

keel's own `ci.yml` is the conformance run. It calls node-gate through a local path with every input set: a floor
leg per engines floor, Postgres from the pinned image in a database and with a password of its own, a `$` line,
`fixtures/migrations` for squawk (changed scope, the config named) and for the `db-fixture` script, the shell
scripts in `fixtures/scripts` and `release`, and `fixtures/image/Dockerfile`, whose two targets share a stage and
run with hardened docker-args, for image-smoke. It calls uv-gate on `fixtures/uv-project` with Postgres, every step
and db-setup with a `$` line, and runs actionlint over every workflow. `test/conformance.test.ts` holds that the
call sets every input and uses these beyond their defaults.

A change to a workflow file, or to `release/` or `fixtures/`, needs a changeset naming `@keel-kit/ci-workflows`:
the files live outside what Changesets watches. `pnpm --filter @keel-kit/ci-workflows changeset-check [<base>]`
fails when such a change since `<base>` (default `HEAD^1`) has none.

## Lessons

- A job-level `if:` that skips a required job blocks the merge under an unexpanded name, and a skipped job
  reports success. Only the aggregate `gate` has an `if:`, and it fails on anything but success.
- GitHub refuses a matrix built from an empty list; a placeholder leg whose steps skip keeps the job, and its
  name, present.
- An empty service image starts no service, so Postgres needs no job-level condition.
- Service containers take no command, so server settings go through `ALTER SYSTEM` and a container restart. The
  restart gives the container a new ephemeral host port: read the port after it, not from the job context.
- In a called workflow `github.workflow` is the caller's name, so a workflow-level concurrency group there would
  cancel or block the caller.
- A pull request opened with `GITHUB_TOKEN` starts no workflow, so Renovate and the version pull request act as a
  GitHub App.
- `changeset publish` refuses a dist-tag in artifact mode, so snapshots publish the scanned tarballs one by one.
- A command inside `while read ...; done <<< "${lines}"` inherits the loop's stdin and can swallow the remaining
  lines, so a gate passes without running them. Read the lines into an array first and give no command stdin.
- `npm view --json` prints its error object on stdout: only a zero exit with an attestation object proves
  provenance.
- A quoted value for a list setting such as `shared_preload_libraries` is one element, so `a,b` names one library
  called `a,b` and the server does not start.
- The official Postgres image's first start runs a temporary server on the socket only; probe readiness over TCP.
- shellcheck's default severity reports style and info notes that `bash -n` never sees, so a repository that only
  parsed its scripts fails at the default; it picks a severity, and skips rules in a `.shellcheckrc`.
- squawk's `--exclude` replaces a config file's `excluded_rules` instead of adding to them.
- Lint every migration ever written and a repository with history fails on hundreds of findings it will never
  rewrite; on pull requests the lint belongs on the migrations that change.
- Targets of one Dockerfile built in separate jobs build their shared stages once per job. Built in order on one
  builder, they build them once. buildx outside build-push-action reads the cache service only once the runtime's
  token and address are in the environment.

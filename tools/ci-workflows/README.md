# @keel-kit/ci-workflows

## Purpose

The reusable GitHub Actions gates for pnpm and uv repositories, the scheduled Renovate workflow and keel's release workflow. It is a private Changesets package, so the workflows carry one version that callers pin.

## Install

Nothing to install: callers reference the workflows by commit SHA. The package is private and never published; its version is the version of the workflow files.

## API

No code entry. The reusable workflows live at the repository root in `.github/workflows`, where GitHub requires them: `node-gate.yml` and `uv-gate.yml` (gates for pnpm and uv repositories, each with one aggregate required job named `gate`), `renovate.yml` (scheduled, self-run Renovate) and keel's own `release.yml`.

Callers pin a workflow by commit SHA with the package's tag as the version comment.

## Seams

The caller's package scripts and project files, explicitly passed secrets, and runner labels are the workflows' inputs.

## Testing

keel's own CI calls node-gate through a local path with every input set; action-pins runs over every workflow file. A change to a workflow needs a changeset naming this package, because the files live outside its folder.

## Lessons

- A job-level `if:` that skips a required job blocks the merge under an unexpanded name; only the aggregate `gate` job has one.

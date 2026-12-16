# keel

A toolkit of small packages for AI-centred web and phone apps, built in waves. Start with
`docs/ARCHITECTURE.md`, then the domain document under `docs/design/` for the package you work on.
`keel-map.json` is the source of truth for names, layers, dependencies and build waves. Work is
tracked in GitHub Issues and the project board. Built so far (waves 1 to 7), none published: `dev-config`,
`result`, `contract-kit`, `tokens`, `motion`, `icons`, `base`, `log`, `cron`, `guards`, `consumer-check`,
`file-lock`, `env`, `copy`, `event-log`, `pg-kit`, `file-store`, `sqlite-kit`, `jobs`, `drive`, `test-gate`,
`http-guard`, `lifecycle`, `push`, `agent-contract`, `cli-pin`, `ui-contracts`, `log-stream`, `event-log-postgres`,
`pg-test`, `proc`, `measure-harness`, `auth`, `agent-stdio`, `agent-sessions`, `agent-claude-wire`, `ask`, `mcp-kit`, `theme`, `device`, `ui-guard`, `browser`, `auth-passkey`, `agent-conformance`, `approval-gate`, `chat-state`, `app-shell`, `installable`, `ui-web`, `ui-conformance`, `drive-cli`, `agent-claude-cli`, `agent-claude-sdk`, `chat-ui`, `ios-device`, and in `tools/`, never published to npm, `toolkit-check` and `ci-workflows`
(its workflows live in `.github/workflows/`; callers pin its tag).

## This repository is public

Everything committed here, and every issue, PR and commit message, is published.

- Brand-free everywhere, documents included: no names of other people or organisations, and products named only
  where keel itself uses them.
- No personal names, absolute local paths, hostnames, device identifiers or account names.
- Lineage in the design documents names the source project of each lesson.
- When unsure whether something may be named, leave it out and ask.

## Building a package

- Build from its section in the domain document: public surface, dependencies, seams, conformance kit.
  Change the document in the same PR when the design changes.
- One owner per fact. Before defining a type, seam or helper, find its owner in the package map and import it.
- The owner of a seam ships its contract and fakes under `./testing`. Tests stay small and sit on contracts.
- Packages are brand-free: projects pass names in.
- When a package replaces code in a source project, plan that project's switch in the same issue.

## Stack

TypeScript 7, pnpm workspaces, Changesets, Vitest, oxlint and Biome; presets in `packages/dev-config`.

- `devEngines` in the root `package.json` is the only Node and pnpm pin; pnpm downloads Node 26.14.0. Do not
  add `.node-version`, `.npmrc` or a `packageManager` field.
- Every dependency comes from the catalog in `pnpm-workspace.yaml` (`catalogMode: strict`); peers use
  `catalog:peers`. Its settings block is a copy of `packages/dev-config/pnpm-settings.yaml`; change both.
- Package names use the scope in `packages/dev-config/keel.json`, and every package manifest repeats its
  `author` and `repository`. Export entries list `keel-source` first, and
  `publishConfig.exports` repeats them without it. Each package `tsconfig.json` sets
  `customConditions: ["keel-source"]`. A package with a neutral root keeps it neutral through its own
  `.oxlintrc.json`; the layout is in `packages/dev-config/README.md`.
- Tests: `test/*.test.ts` (unit) and `test/*.contract.test.ts` (contract) under each package in `packages/`
  and `tools/`, run by the root Vitest config, plus `test/*.db.test.ts` (database) in a Vitest project of its
  own per Postgres package, with that package's `test/global-setup.ts`. Point `TMPDIR` at a scratch folder for
  long runs.
- measure-harness's video analysis is Python, a uv script with pinned inline dependencies; its tests run with
  `uv run --script packages/measure-harness/test/analyze_test.py`. `pnpm check` does not run them: CI does, in a
  job shared with the drive-cli helper tests. Run those from packages/drive-cli with `python3 -B -m unittest discover -s test -p '*_test.py'`.
- Before a PR: `pnpm install --frozen-lockfile`, then `pnpm check`, which runs `pnpm build`, then
  `pnpm check:toolkit` (`tools/toolkit-check`, keel's own package conventions on the packed tarballs), and ends
  with the built guard commands CI runs after its gate: `keel-guard` (the whole-tree guard of
  `guard.config.ts`) and `keel-check`. Add a
  changeset (`pnpm exec changeset`) for every change to files that ship. The database tests need Docker (or
  `KEEL_PG_TEST_URL`, a Postgres superuser URL); without a server they fail, never skip.
- CI also runs the renderer and app shell contracts in Chromium and WebKit. Install both with `pnpm --filter @keel-kit/ui-web exec playwright install chromium webkit` and run `pnpm --filter @keel-kit/ui-web exec vitest run --config vitest.browser.ts`.
- While working on a few packages: `pnpm check --changed` typechecks and tests only the packages changed since
  the merge base with `origin/main` and their dependents; `--step test` runs one step. Pull requests run this
  in CI; the merge queue covers every package.
- `pnpm run x --flag` passes flags through; a literal `--` is forwarded to the script.

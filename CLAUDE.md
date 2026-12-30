# keel

A toolkit of small packages for AI-centred web and phone apps, built in waves. Start with
`docs/ARCHITECTURE.md`, then the domain document under `docs/design/` for the package you work on.
`keel-map.json` is the source of truth for names, layers, dependencies and build waves. Work is
tracked in GitHub Issues and the project board. Wave 9 includes three workspace packages and two independently built [native libraries](native/README.md). Passage consumes both libraries and retains React Native as a comparison under `examples/native-comparison/`. Follow the platform instructions for native checks. Wave 10 adds the judge package over structured calls. Wave 11 adds documents, report controls and a workspace with a local example. No packages are published yet. See the [build order](docs/ARCHITECTURE.md#build-order) for packages by wave. Use `pnpm guide` for interactive examples. The discovery package owns reference generation. Keep package facts in their existing owners and update the applicable examples when a public surface changes.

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
- While working: only the test files for what you changed (`pnpm exec vitest run <file>`). Subagents do the same
  and leave typecheck, lint, builds and wider suites to the main agent.
- Once, when the change is complete: `pnpm install --frozen-lockfile`, then `pnpm check --changed`, which covers only
  the packages changed since the merge base with `origin/main` and their dependents; `--step test` runs one step.
  Pull requests run it in CI, and the merge queue runs the full `pnpm check`, so don't run the full one locally.
  After a failure, rerun only what failed plus what the fix touched.
- The full `pnpm check` runs `pnpm build`, then `pnpm check:toolkit` (`tools/toolkit-check`, keel's own package
  conventions on the packed tarballs), and ends with the built guard commands: `keel-guard` (the whole-tree guard of
  `guard.config.ts`) and `keel-check`.
- New tests only for contracts and things that must not break; not test-first, not one per change. Add a
  changeset (`pnpm exec changeset`) for every change to files that ship. The database tests need Docker (or
  `KEEL_PG_TEST_URL`, a Postgres superuser URL); without a server they fail, never skip.
- CI also runs the renderer and app shell contracts in Chromium and WebKit. To reproduce a failure there, install both with `pnpm --filter @keel-kit/ui-web exec playwright install chromium webkit` and run `pnpm --filter @keel-kit/ui-web exec vitest run --config vitest.browser.ts`.
- `pnpm run x --flag` passes flags through; a literal `--` is forwarded to the script.

## Package versioning

- Changesets owns each package’s release line. Include a changeset for each affected package, including generated references and bundled dashboards when their shipped content changes. Keep only the declared fixed groups synchronized. Never bump manifests by hand to identify a local build.
- For a local distributable, commit the intended source and run `pnpm trial` as described in the [rehearsal guide](tools/ci-workflows/README.md#first-release-rehearsal). Use the exact per-package prereleases in the receipt. Plain workspace builds and raw packs are for checks only. Keep the original artifacts for a retry. Every rebuild gets a new identity.
- Before relying on a CLI, check that binary’s `--version`. For libraries, verify each installed manifest and peer range. Compare `keel adoption <pkg> --json` with `keel describe <pkg> --json` from the consuming directory. If they differ, use the installed package’s docs and exports. The plugin version identifies the guidance bundle only.
- Report package name, exact version, source revision and artifact integrity for handoffs. Distinguish planned targets, trials and published versions. A merge or rehearsal grants no permission to publish, tag, change consumer pins or arm a workflow.

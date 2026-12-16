# keel

A toolkit of small packages for building AI-centred web and phone apps: agent sessions, a themeable design
language with enforced primitives, chat and app shell, realtime data, an application server kit, and the tools
agents use to drive browsers and phones.

Status: **designed; the packages are built in waves**, tracked in [issues](../../issues). Waves 1 to 7 are built:
`dev-config`, `result`, `contract-kit`, `tokens`, `motion`, `icons`, `base`, `log`, `cron`, `guards`,
`consumer-check`, `file-lock`, `env`, `copy`, `event-log`, `pg-kit`, `file-store`, `sqlite-kit`, `jobs`, `drive`,
`test-gate`, `http-guard`, `lifecycle`, `push`, `agent-contract`, `cli-pin`, `ui-contracts`, `log-stream`,
`event-log-postgres`, `pg-test`, `proc`, `measure-harness`, `auth`, `agent-stdio`, `agent-sessions`, `agent-claude-wire`, `ask`, `mcp-kit`, `theme`, `device`, `ui-guard`, `browser`, `auth-passkey`, `agent-conformance`, `approval-gate`, `chat-state`, `app-shell`, `installable`, `ui-web`, `ui-conformance`, `drive-cli`, `agent-claude-cli`, `agent-claude-sdk`, `chat-ui`, `ios-device`, under [packages/](packages/), and under
[tools/](tools/) keel's own package check `toolkit-check` and `ci-workflows`, the reusable CI gates and the release
workflow. Nothing is published yet.

## Where to start

| You want | Read |
|---|---|
| The map: rules, domains, build order, decisions | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| One package's design: purpose, public surface, dependencies, test kit | its domain document under [docs/design/](docs/design/) |
| Names, layers and dependencies as data | [keel-map.json](keel-map.json) |

## What is in it

The domains below are designed; the packages listed above are built.

| Domain | Provides |
|---|---|
| Toolkit platform | Presets, error model, conformance kits, shared seams, guards, CI gates |
| Agent runtime | One session contract with backends for Claude Code, the Agent SDK, Codex and the Messages API |
| Design foundation | Tokens, motion, icons, primitive contracts, themes, web and native renderers |
| Application surface | Chat state and chat UI, app shell, installable-app support |
| Realtime and data | Sequenced event log, Postgres and SQLite kits, file store, jobs |
| Application server kit | Auth, HTTP guards, environment contract, logging, push, mail |
| AI and automation | Question rules, approval gate, model budget, structured calls |
| Interaction drivers | One browser package, the `drive` command, iOS and Android drivers |

## How it is organised

- **Small packages, grouped in families.** Each package has one job and one owner for every concept it
  defines. Packages in a family share a version line, so a consumer follows a handful of versions, not one per
  package. An app installs only what it runs.
- **Layers.** `foundation < core < adapter < kit < surface`, with `tooling` beside them. Cores are
  platform-neutral; Node, browser and React Native bindings sit in adapters.
- **Injected seams and one kind of test kit.** Time, storage, transport and processes come in from outside.
  Whoever owns a seam ships its contract and its fakes, and every implementation passes the same cases.
- **Brand-free.** No project, client or personal names in code, schemas, defaults or fixtures. A leak guard
  enforces it.
- **A theme is one document** that defines a whole design language. Application code is assembled from
  primitives only, and tooling makes anything else a failing check.

## Stack

TypeScript 7, pnpm workspaces, Changesets, Vitest, oxlint and Biome. Packages ship compiled ESM with type
declarations and live under `packages/`. What is never published to npm lives under `tools/`: the workspace's own
package check, and the reusable GitHub Actions workflows, which callers pin by the tag of `ci-workflows`.

## Using a keel package

Available once keel's packages are published. Every package is published under the npm scope `@keel-kit`.
Applications pin exact versions:

```sh
pnpm add --save-exact @keel-kit/dev-config
```

### Linking a local checkout

Two routes try keel code in an application without writing a local path into its committed files. Both are
described in the [consumer-check README](packages/consumer-check/README.md):

- **Installing unreleased packages.** Publish snapshot versions of the packages to a registry on your own
  machine and install them from there, as an application will install released ones; `keel-check` passes. The
  steps are under "Trying packages before a release".
- **Running a checkout you are changing.** `keel-link <path-to-keel> <name...>`, from
  `@keel-kit/consumer-check`, points the installed packages at the checkout's package folders, so a watched
  build there is what the application runs; `keel-unlink` puts them back. No manifest, lockfile or workspace file
  changes, and `keel-check` fails while a link stands. Before a release, install consumer-check by the first
  route.

`pnpm link` and a `file:` or tarball dependency write a local path into `package.json` and the lockfile, and
`keel-check` rejects them.

## Working on keel

The development toolchain has one owner: `devEngines` in the root `package.json` pins Node 26.14.0 and pnpm
11.28.2. pnpm downloads that Node and runs every script on it; there is no `.node-version` and no `.npmrc`. Any
Node 22.18 or newer can start pnpm. Packages declare `engines.node >=22.18.0` (guards and pg-test
`^22.18.0 || >=24.11.0`), and CI tests each floor too.

```sh
pnpm install --frozen-lockfile
pnpm check            # the whole gate, in order, stopping at the first step that fails:
pnpm dedupe --check   #   lockfile is deduplicated
pnpm typecheck        #   tsc over the root config and every package
pnpm lint             #   oxlint with type-aware rules, warnings fail
pnpm format:check     #   biome ci; `pnpm format` writes the fixes
pnpm test             #   vitest: unit (*.test.ts), contract (*.contract.test.ts) and database (*.db.test.ts)
                      #   projects
pnpm build            #   tsc per package into dist
pnpm check:toolkit    #   tools/toolkit-check: packs every published package, then checks layers, platforms,
                      #   the map, packed exports, source condition, publisher fields, fixed groups, pins,
                      #   changesets and the API against the last published version
pnpm exec keel-guard  #   the whole-tree guard of guard.config.ts (a local .leak-terms or KEEL_LEAK_TERMS adds terms)
pnpm exec keel-check  #   consumer-check over the repository
pnpm check --changed  # the same gate while you work on a few packages: typecheck and test cover only the
                      #   packages changed since the merge base with origin/main and the packages that
                      #   depend on them; the other steps still run over the repository
pnpm check --changed --step test   # one step of it; --step repeats, --base <ref> names another base
pnpm exec changeset   # add a changeset for every change to files that ship
```

The database tests run on the Postgres server that `KEEL_PG_TEST_URL` names (a superuser URL), or else on a
container started from pg-test's pinned image, so locally they need Docker. Without a server they fail; they never
skip.

measure-harness's video analysis is a uv script; `pnpm check` does not run its tests:

```sh
uv run --script packages/measure-harness/test/analyze_test.py
```

A `--changed` run prints what it covers. A change outside the packages (the lockfile, the catalog, a root
config, a workflow, the map) covers every package; `docs/`, pending changesets, root Markdown and the licence
cover none.

CI (`.github/workflows/ci.yml`) runs on every pull request, in the merge queue and on `main`. The `node` job
calls keel's own reusable gate for pnpm repositories, which runs that gate against a Postgres service, then the
copy catalog's typecheck cost, the changeset checks, squawk over the migration fixtures, shellcheck over the shell
scripts, keel-guard, keel-check and an image smoke build, and the test step on each engines floor (Node 22.18.0
and 24.11.0). The `python` job runs the reusable uv gate on a fixture project, `analyze` runs measure-harness's
analysis tests, `workflows` runs actionlint, and `leak` the leak scan; the required check is `gate`, which needs
all five. A pull request runs the gate with `--changed` against its base; the merge queue and `main` cover every
package. The leak scan is guards' dependency-free command, which runs with plain `node` before any install.
To run it without a term list, with guards' built-in generic rules:

```sh
node packages/guards/src/leak-scan/main.ts --terms-optional
```

Inside the workspace, packages resolve each other's TypeScript sources through the `keel-source` export
condition, so nothing needs building before a typecheck or a test. Every dependency version comes from the
catalog in `pnpm-workspace.yaml`.

## License

MIT. See [LICENSE](LICENSE).

# keel

A toolkit of small packages for building AI-centred web and phone apps: agent sessions, a themeable design
language with enforced primitives, chat and app shell, realtime data, an application server kit, and the tools
agents use to drive browsers and phones.

Wave 9 adds three workspace packages, [Swift and Compose transcript libraries](native/README.md) and a [mobile comparison](examples/native-comparison/README.md). Wave 10 adds [rubric scoring and fail-closed classification](packages/judge/README.md). Wave 11 adds [multi-task report authoring](tools/workspace-example/README.md). See the [package map](keel-map.json) for dependencies. See [issues](../../issues) for progress. No packages have been published to npm yet.

## What you can build

- Validate model results with [structured calls](packages/structured-call/README.md), persist an [event log in SQLite](packages/event-log-sqlite/README.md) or operate a leased [Android target](packages/android/README.md).
- Give an agent a [Codex](packages/agent-codex/README.md) or [Messages](packages/agent-messages/README.md) backend, connect [view actions](packages/agent-view/README.md) to a tab and track [model spend](packages/model-budget/README.md). Use the [LLM client](packages/llm-client/README.md) for individual calls and [embeddings](packages/embeddings/README.md) for local search.
- [Pair a device](packages/auth-pairing/README.md), schedule [Postgres jobs](packages/jobs-postgres/README.md), track [mail delivery](packages/mail/README.md) and recover a [file-backed event log](packages/event-log-file/README.md) after a restart.
- Collect [client diagnostics](packages/client-health/README.md) and drive a native app or web page in [iOS Simulator](packages/ios-sim/README.md).

## Explore locally

From a checkout, install the pinned workspace and start the [interactive guide](tools/playground/README.md).

```sh
pnpm install --frozen-lockfile
pnpm guide
```

Open the local address printed by the server. Explore the package reference, try component states at different screen sizes and follow the application examples. Open [Theme studio](packages/theme-studio/README.md) at `#studio` to create a theme from a colour, edit a preset and compare it with a saved version. Export a theme for an application or a Studio project for further editing. The [theme skill](plugins/keel/skills/theme/SKILL.md) helps an agent use the same generator and checks. The guide and [discovery CLI](packages/discovery/README.md) share their reference. For a terminal-only tour from a fresh install, run the following from the repository root.

```sh
pnpm build
node packages/discovery/dist/bin/keel.js search "streaming chat with approvals"
node packages/discovery/dist/bin/keel.js examples Composer --json
```

Before adding a dependency, check what the project has adopted, planned or declined in [its adoption file](packages/consumer-check/README.md). Use the installed package's exports and version for the implementation. A future wave in the map is a design reference.

## Using Keel with an agent

The [Keel plugin](plugins/keel/README.md) is available as `keel@keel` from this repository's marketplace for Claude Code and Codex. Start with `keel:use` to find an owner. The other skills cover UI, native apps, application assembly, agents, adoption and extension. The plugin and the discovery CLI install separately. Both work without a hosted documentation service.

Adopting projects can add the [project instruction](plugins/keel/skills/adopt/references/project-rule.md) to their shared context. The plugin respects each project's adoption decisions.

## Where to start

| You want | Read |
|---|---|
| The map: rules, domains, build order, decisions | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| One package's design: purpose, public surface, dependencies, test kit | its domain document under [docs/design/](docs/design/) |
| Names, layers and dependencies as data | [keel-map.json](keel-map.json) |

## What is in it

The domains below are designed; the [build order](docs/ARCHITECTURE.md#build-order) distinguishes built packages from later work.

| Domain | Provides |
|---|---|
| Toolkit platform | Presets, error model, conformance kits, shared seams, guards, CI gates, discovery and playground |
| Agent runtime | One session contract with backends for Claude Code, the Agent SDK, Codex and the Messages API |
| Design foundation | Tokens, motion, icons, primitive contracts, themes, web rendering and mobile prototypes |
| Application surface | Chat state and chat UI, app shell, installable-app support |
| Realtime and data | Sequenced event log, Postgres and SQLite kits, file store, jobs |
| Application server kit | Auth, HTTP guards, environment contract, logging, push, mail |
| AI and automation | Question rules, approval gate, model budget, structured calls |
| Interaction drivers | One browser package, the `drive` command, iOS and Android drivers |

## How it is organised

- **Small packages, grouped in families.** Each package has one job and one owner for every concept it
  defines. Each package has its own version. Only declared Changesets fixed groups advance together. An app installs only what it runs.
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
package check, local playground and reusable GitHub Actions workflows, which callers pin by the tag of `ci-workflows`.

## Using a keel package

Available once keel's packages are published. Every package is published under the npm scope `@keel-kit`.
Applications pin exact versions:

```sh
pnpm add --save-exact @keel-kit/dev-config
```

### Identifying a build

Changesets calculates each package’s next release from its pending changesets. Run `pnpm trial` on a committed revision to [rehearse the first release](tools/ci-workflows/README.md#first-release-rehearsal) without publishing. Each trial adds a unique development suffix to those targets. For example, a trial targeting 0.1.0 might install `0.1.0-dev.1797541200000.r86e1245c4dbf8bad83790cff`. The workspace placeholder `0.0.0` is for development in the checkout.

Use the installed command’s `--version` or the installed library’s manifest. In a consumer, `keel adoption <pkg> --json` reads the installed version and `keel describe <pkg> --json` reads the version in the bundled reference. The plugin has its own bundle version. Keep the receipt and tarballs together for exact replay.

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
pnpm build            #   compile, verify the generated reference and bundle the guide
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
condition, so nothing needs building before a typecheck or a test. The published types are in each package's `dist`,
which `pnpm build` writes. [dev-config](packages/dev-config/README.md#an-app-inside-a-workspace) shows how an app in
this repository is set up. Every dependency version comes from the
catalog in `pnpm-workspace.yaml`.

## License

MIT. See [LICENSE](LICENSE).

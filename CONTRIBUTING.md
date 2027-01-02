# Working on keel

Read [CLAUDE.md](CLAUDE.md) for the rules of a change and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layers and the build order.

## Checks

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

## Builds and local checkouts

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

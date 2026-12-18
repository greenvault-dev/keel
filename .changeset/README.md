# Changesets

Every change to a file that ships in a package needs a changeset: a short Markdown file in this folder that
names the packages it releases and the bump for each, with a line for the changelog.

```sh
pnpm exec changeset          # interactive: pick packages and bumps, write the summary
pnpm exec changeset status   # what the pending changesets would release
```

`changeset init` is interactive only; `config.json` here is maintained by hand. Rules it encodes:

- `format` is `false`. Changelogs are not run through a formatter.
- Private packages are versioned and tagged like public ones.
- Only files that ship mark a package as changed (`changedFilePatterns`). Tests and fixtures do not need a
  changeset.
- `fixed` holds one version line per package family. A package declares its family once, in its
  `package.json` field `keel.fixedGroup`; `pnpm check:toolkit` fails when `fixed` does not match.

Snapshots use the calculated target of each package plus a unique prerelease suffix. Use the [trial command](../tools/ci-workflows/README.md#first-release-rehearsal) for distributable development builds. A new build needs a new suffix even when the pending changesets have not changed. Include the owners of generated content when a change affects their distributed output.

Changesets accumulate until the first release; `changeset version` runs in the release pull request.

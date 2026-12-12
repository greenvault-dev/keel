---
"@keel-kit/toolkit-check": minor
---

First release of toolkit-check, keel's own package checks, run as `pnpm check:toolkit` after the build. It owns
the `keel` package.json field and the `keel-map.json` schema, and holds every package to layers and per-subpath
platforms (with the neutral-root lint override), cycles, unique names, map dependencies and waves, the
`./testing` shape and seam ownership, packed exports and files on the real tarballs, the API against the last
published version, changesets, catalog and peer specs, engines floors, action pins, fixed groups, the source
condition and the publisher fields. A check that examined nothing is a finding, and a package with no published
baseline is reported as a note. It replaces the workspace script that checked exports, conditions, scope,
publisher fields and fixed groups.

The bin packs only when a selected check reads tarballs. A failed pack prints pnpm's own error, the checks that
need no tarball still run and report, and the build is blamed only when a dist folder is missing. Pattern export
targets are checked against the tarball, the map's `only` is held to the imports, engines-floor counts only
Node versions of jobs that run the tests, and an import that crosses into another platform's entry is one
finding at that import.

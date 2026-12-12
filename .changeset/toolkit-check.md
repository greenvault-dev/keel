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

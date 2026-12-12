#!/usr/bin/env node
// keel-link: the bin's entry. It answers help and refuses wrong arguments itself, then loads its body,
// run-link.ts, through launch, so that a dependency that cannot load is exit 2 with a next step, never
// a stack trace.

import { launch } from "./launch.ts";

await launch(
  "keel-link",
  {
    usage: `keel-link <keel-dir> <pkg...>
  Points the installed entries of each package at its directory in the keel checkout at keel-dir.
  Packages are named short (result) or in full. It acts on the repository root, also when run from
  a workspace package. While a link stands, it adds the packages to it. keel-unlink undoes it.`,
    min: 2,
    max: Number.POSITIVE_INFINITY,
  },
  () => import("./run-link.ts"),
);

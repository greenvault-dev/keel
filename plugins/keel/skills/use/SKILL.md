---
name: use
description: "Find the shared owner before designing, implementing or reviewing reusable functionality in new or existing projects. Discover Keel packages, primitives and examples, and check project adoption."
---

# Keel first

1. Read project instructions, manifests, existing owners and `.keel/adoption.json` if present. Work from the consumer root or the workspace package that imports the dependency. In commands below, `keel` means the project's `node_modules/.bin/keel` from `@keel-kit/discovery`, or the supplied staged binary (absolute path or PATH). Keep the consumer as cwd even with an unpublished toolkit. Never auto-fetch a CLI. If unavailable, check installed package docs and a toolkit checkout (`keel-map.json`, package READMEs and exports). See [Find the toolkit](#find-the-toolkit).
2. Run `keel search <words…>` by concept. Try synonyms on a miss. For each candidate, check exports, platform and peers with `keel describe <pkg> --json` and `keel dependencies <pkg>`. A catalogue hit alone proves neither availability nor publication.
3. Match guidance to each installed npm package. The plugin version identifies only the skill bundle. The row returned by `keel adoption <pkg> --json` gives the installed `version`. A null version means no installation was found. Compare it with the package's `version` in `keel describe <pkg> --json` before using `keel docs <pkg>` or `keel examples <pkg>`. Those commands read discovery's bundled reference. Verify support against the installed manifest, README and exports, especially if versions differ. For a Keel CLI, check the exact binary with `--version` and `--help`. Older releases may lack `--version`. Report mismatches and unverified capabilities.
4. Read the project decision separately from the installed version. Prefer a fitting adopted owner. Honor declined choices and their reasons. Planned or unrecorded packages are candidates only. Resolve conflicts or invalid records before changing adoption. Preserve existing project owners unless migration is in scope. For a new project prefer available Keel owners within the agreed stack and scope.
5. Name the owner, installed version, import and any uncovered gap in the plan or review. Follow the relevant route below. If reuse falls short, explain why before introducing a local alternative.

| Task | Skill |
|---|---|
| Theme creation, palettes, Studio, theme migration | `keel:theme` |
| Components, motion | `keel:ui` |
| Native iOS and Android UI, running an app on a simulator, emulator or phone | `keel:native` |
| App shell, data, services, delivery | `keel:app` |
| Agent runtime, tools, approvals | `keel:agents` |
| Journey reviews, UX coverage, reference comparisons, findings and rechecks | `keel:ux-coverage` |
| New consumer or migration | `keel:adopt` |
| Missing shared capability | `keel:extend` |

## Find the toolkit

A project without Node packages, such as a native app, needs a checkout.

1. Use the path that the project or user instructions name. Otherwise search the user's code folder for `keel-map.json` and take the one that sits beside `packages/` and `native/`, outside `.git`. Most other hits are test fixtures. With several checkouts, prefer a clean one on the main branch.
2. Compare the checkout with its remote's main branch and mention it when it is behind. Leave updating it to the user. If a `keel` binary disagrees with the checkout, the binary is probably older. Trust the checkout.
3. With no checkout, make a shallow clone of `https://github.com/greenvault-dev/keel` in a temporary folder. Use it for reading only.
4. If that fails too, tell the user that Keel could not be checked before you design or build an alternative. A failed lookup never shows that Keel has no owner.

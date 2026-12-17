---
name: use
description: "Find the shared owner before designing, implementing or reviewing reusable functionality in new or existing projects. Discover Keel packages, primitives and examples, and check project adoption."
version: 0.1.1
---

# Keel first

1. Read project instructions, manifests, existing owners and `.keel/adoption.json` if present. Work from the consumer root. In commands below, `keel` means the project's `node_modules/.bin/keel` from `@keel-kit/discovery`, or the supplied staged binary (absolute path or PATH). Keep the consumer as cwd even with an unpublished toolkit. Never auto-fetch a CLI. If unavailable, check installed package docs and any supplied toolkit checkout (`keel-map.json`, package READMEs and exports). Report gaps in coverage.
2. Run `keel search <words…>` by concept. Try synonyms on a miss. For a candidate use `keel describe <pkg>`, `keel dependencies <pkg>`, `keel docs <pkg>` and `keel examples <pkg>` as needed. All commands accept `--json`. Verify the export, platform and version against the actual installation. A catalogue hit alone proves neither availability nor publication.
3. Check `keel adoption [pkg] --json` against the project record. Read the decision separately from the installed version. Prefer a fitting adopted owner. Honor declined choices and their reasons. Planned or unrecorded packages are candidates only. Resolve conflicts or invalid records before changing adoption. Preserve existing project owners unless migration is in scope. For a new project prefer available Keel owners within the agreed stack and scope.
4. Name the owner, import and any uncovered gap in the plan or review. Follow the relevant route below. If reuse falls short, explain why before introducing a local alternative.

| Task | Skill |
|---|---|
| Theme creation, palettes, Studio, theme migration | `keel:theme` |
| Components, motion | `keel:ui` |
| App shell, data, services, delivery | `keel:app` |
| Agent runtime, tools, approvals | `keel:agents` |
| Journey reviews, UX coverage, reference comparisons, findings and rechecks | `keel:ux-coverage` |
| New consumer or migration | `keel:adopt` |
| Missing shared capability | `keel:extend` |

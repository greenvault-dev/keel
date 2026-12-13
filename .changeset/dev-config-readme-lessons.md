---
"@keel-kit/dev-config": patch
---

README: a root `biome.json` that sets its own `files.includes` must repeat the preset's Markdown exclusion,
because Biome replaces arrays from `extends` instead of merging them. Vitest loads a `globalSetup` file in its own
`__vitest__` environment, so a source condition set only in `ssr.resolve.conditions` does not reach it.

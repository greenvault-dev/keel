# @keel-kit/theme

## 0.1.0

### Minor Changes

- 384e86d: Add tab-scoped view tools, reduced health reports and a mountable theme editor with a local host. Allow embedded web providers and catalogues to scope theme projection to their own subtree.
- 5f98b55: The base icons gain `redo`, `cut`, `paste` and `comment`. `projectDocument` in `@keel-kit/theme/web` writes the values of a theme for an isolated document, such as a preview in a frame.
- faa3ce3: Write one theme file for native apps with `nativeThemeFile` or `keel-studio native`. The Swift and Compose libraries read it and add a button, a row with its section and a confirmation.
- 65e10cf: Share the paper and ledger fixtures across renderer and application tests.
- e4f6a43: Create two-mode palettes and accessible three-line charts from a seed, combine preset sections, and project independent popover materials. Theme documents now use version 2. Parsing upgrades version 1 with a solid popover. Add `material.surfaces.popover` to TypeScript literals and exhaustive material tables.
- 2183668: First release of theme. The design language as a versioned ThemeDocument with migration, parsing, completeness and contrast checks, and per-renderer projections. Includes first-paint HTML and a conformance kit with web and native snapshots.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 68a0f80: Give rehearsal and pull request builds unique prerelease versions on each package’s release line. Verify the packed versions and integrity before use, and pin each package separately in consumer examples.
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [1b31b90]
- Updated dependencies [2183668]
- Updated dependencies [782384e]
- Updated dependencies [a221445]
- Updated dependencies [943a6d7]
- Updated dependencies [0279e78]
- Updated dependencies [5f98b55]
- Updated dependencies [cda4090]
- Updated dependencies [68a0f80]
- Updated dependencies [f38e2bf]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [92c6e73]
- Updated dependencies [5469af0]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [e4f6a43]
- Updated dependencies [0279e78]
- Updated dependencies [5469af0]
- Updated dependencies [7567f84]
- Updated dependencies [92c6e73]
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/copy@0.1.0
  - @keel-kit/device@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/icons@0.1.0
  - @keel-kit/tokens@0.1.0

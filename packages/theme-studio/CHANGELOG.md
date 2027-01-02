# @keel-kit/theme-studio

## 0.1.0

### Minor Changes

- 384e86d: Add tab-scoped view tools, reduced health reports and a mountable theme editor with a local host. Allow embedded web providers and catalogues to scope theme projection to their own subtree.
- 22e283b: Explain version retention in Theme Studio with an optional save notice. Accept an explicit empty release age exclusion list while enforcing the installed delay. Refresh adoption and export guidance.
- faa3ce3: Write one theme file for native apps with `nativeThemeFile` or `keel-studio native`. The Swift and Compose libraries read it and add a button, a row with its section and a confirmation.
- e4f6a43: Edit and compare themes across phone and desktop previews. Create a palette from a colour, lock sections across presets, restore revisions, and transfer settings with Studio projects. The local CLI can generate and check theme documents and open older files for migration.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- a407899: Identify conflicting records by author, distinguish named theme exports and show how to wait for visible content before capture.
  
  The guide explains which themes the playground uses and resets copy feedback when the displayed snippet changes.
- 5f98b55: The page registers the renderer's words, so its buttons and menus are labelled. An app that embeds the studio registers `uiCopy` from ui-contracts with its CopyProvider.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [1b31b90]
- Updated dependencies [384e86d]
- Updated dependencies [f94b114]
- Updated dependencies [782384e]
- Updated dependencies [a221445]
- Updated dependencies [943a6d7]
- Updated dependencies [5f98b55]
- Updated dependencies [faa3ce3]
- Updated dependencies [cda4090]
- Updated dependencies [68a0f80]
- Updated dependencies [f38e2bf]
- Updated dependencies [943a6d7]
- Updated dependencies [65e10cf]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [92c6e73]
- Updated dependencies [5469af0]
- Updated dependencies [782384e]
- Updated dependencies [e4f6a43]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [65e10cf]
- Updated dependencies [e4f6a43]
- Updated dependencies [2183668]
- Updated dependencies [0279e78]
- Updated dependencies [5469af0]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [ec9d3ca]
- Updated dependencies [92c6e73]
  - @keel-kit/base@0.1.0
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/ui-web@0.1.0
  - @keel-kit/copy@0.1.0
  - @keel-kit/theme@0.1.0
  - @keel-kit/file-store@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/tokens@0.1.0

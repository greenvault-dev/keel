# @keel-kit/app-shell

## 0.1.0

### Minor Changes

- 65e10cf: Where a project plugs in: typed manifest of pages, nav, modules and settings slots, own navigator and route model, chat placement.
- 5f98b55: Browser Back closes the open sheet, drawer, menu or popover first and keeps the page and its history. Spread `shell.useProviderProps()` on UiProvider to get this. For a layer you draw yourself, call `ui.useLayer`.
  
  The shell can put the page or the chat in the main pane, on either side. The main pane is never the narrower one, and Tab follows the screen. `paneWidths` sets how wide each may be, `dividerLabel` names the divider between them, `usePanel` gives the same to a frame of your own, and `PageBoundary` keeps a failure inside its pane.
  
  `Layer`, `LayerHost` and `LAYER_KINDS` come from ui-contracts, without the kind `aside`. `PANE_WIDTHS` there takes the place of `DOCK_WIDTH`, and `ui.useLayer` that of `useLayer` of the shell.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 68a0f80: Give rehearsal and pull request builds unique prerelease versions on each package’s release line. Verify the packed versions and integrity before use, and pin each package separately in consumer examples.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [1b31b90]
- Updated dependencies [2183668]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [2183668]
- Updated dependencies [782384e]
- Updated dependencies [a221445]
- Updated dependencies [943a6d7]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [68a0f80]
- Updated dependencies [f38e2bf]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [92c6e73]
- Updated dependencies [5469af0]
- Updated dependencies [384e86d]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [7567f84]
- Updated dependencies [92c6e73]
  - @keel-kit/base@0.1.0
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/event-log@0.1.0
  - @keel-kit/copy@0.1.0
  - @keel-kit/device@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/motion@0.1.0

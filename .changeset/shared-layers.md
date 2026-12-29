---
"@keel-kit/app-shell": minor
"@keel-kit/ui-contracts": minor
"@keel-kit/ui-web": minor
---

Browser Back closes the open sheet, drawer, menu or popover first and keeps the page and its history. Spread `shell.useProviderProps()` on UiProvider to get this. For a layer you draw yourself, call `ui.useLayer`.

The shell can put the page or the chat in the main pane, on either side. The main pane is never the narrower one, and Tab follows the screen. `paneWidths` sets how wide each may be, `dividerLabel` names the divider between them, `usePanel` gives the same to a frame of your own, and `PageBoundary` keeps a failure inside its pane.

`Layer`, `LayerHost` and `LAYER_KINDS` come from ui-contracts, without the kind `aside`. `PANE_WIDTHS` there takes the place of `DOCK_WIDTH`, and `ui.useLayer` that of `useLayer` of the shell.

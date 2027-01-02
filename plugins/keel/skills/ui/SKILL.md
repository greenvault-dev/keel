---
name: ui
description: "See which UI components Keel has before designing, building or reviewing a screen: forms, sheets, menus, lists, tables, toasts, tabs, chat and more, with the full list. Also for motion."
---

# UI components

The [list](#components) holds every general component. One that is missing there, such as a date picker, does not exist in Keel: use the project's choice, and route a shared need through `keel:extend`. Whole features have packages of their own: `chat-ui` for conversations, `app-shell` for navigation, and `report-ui` for editing documents, which has the only chart, for its workbooks.

1. Pick the component. Read its props, states and events in `@keel-kit/ui-contracts`, or with `keel component <id>` where the project has that command. Compare the states, keyboard use and accessibility with what the screen needs.
2. React apps render it with `@keel-kit/ui-web`. Check that the installed version exports it. For SwiftUI and Jetpack Compose, use [Keel native](../native/SKILL.md), which has fewer components.
3. Compose existing components and apply the project's theme and motion. Leave design and checks to the project's own UI workflow.

[keel:use](../use/SKILL.md) says how to read a README, install a package and respect the project's decisions. For a conversation, use `chat-ui` and read “Choose the message layout” in its README before you place messages yourself. For a theme or palette, use [Keel theme](../theme/SKILL.md).

## Components

<!-- index:start, written by `pnpm --filter @keel-kit/discovery write:guide` -->

- `Text`: Words set in one of the text roles; a heading when its role is a title.
- `Icon`: One glyph of the registry's icon set; decorative unless it is given a label.
- `Stack`: Lays its children out in a column with a gap from the space scale.
- `Inline`: Lays its children out in a row that may wrap, with a gap from the space scale.
- `Grid`: Lays its children out in columns, fixed or as many as fit.
- `Inset`: Pads its child by a step of the space scale.
- `Page`: The main region of a screen, with its title and a remembered scroll position.
- `Divider`: A separator between groups of content.
- `Press`: The press behaviour under every pressable primitive: frames, hold and cancel by press kind.
- `Button`: A labelled action; icon-only buttons keep the label as their accessible name.
- `Link`: Navigates to a location; an external link opens outside the app.
- `Field`: A labelled input with help and error text: one line, several lines, a choice or a list of tags. Also called text input, textarea, select, combobox.
- `Form`: Groups fields that submit together.
- `Switch`: Turns one setting on or off, taking effect at once. Also called toggle.
- `Checkbox`: Marks one item of a set as chosen; mixed when only some of its children are. Also called tick box.
- `Segmented`: Picks one of two to five options shown side by side. Also called radio group, toggle group.
- `Chip`: A compact filter, input, choice, lens or status token.
- `Search`: A query field with optional scopes that opens over its content.
- `List`: Holds rows: a plain list, a list to choose from, or a tree.
- `Row`: One item of a list: lead, title, facts and trail, with swipe actions from its row kind.
- `Section`: A labelled group of rows or content, grouped as a block or plain.
- `Card`: A self-contained block of content that may fold.
- `KeyValue`: Pairs of a name and its value, read as a description list.
- `Stat`: One figure with its label and an optional change since last time.
- `Notice`: Tells the person something happened: a toast, a line in place, a banner, or at the bottom edge of its page. Also called toast, snackbar, alert, banner.
- `LiveRegion`: Announces changing text to assistive technology; the only owner of the status and alert roles.
- `EmptyState`: Stands in for content that is empty, still loading or failed, with an optional action. Also called skeleton, loading state, error state.
- `Progress`: Shows how far a task has come, or that it is under way when that is unknown. Also called spinner, loader, progress bar.
- `Badge`: A count or dot that asks for attention or simply counts.
- `Tag`: A short fact or code, optionally in a data colour.
- `StatusMark`: Draws one state of a registry state domain as its glyph, word or code.
- `Swatch`: Shows a data colour, optionally named.
- `Avatar`: Stands for a person or a device by picture, initials or glyph, with its presence. Also called profile picture.
- `Image`: A picture with its alternative text, or decorative.
- `Sheet`: A layer over the page: a modal task, a standalone surface without a scrim, or a confirmation. Also called modal, dialog, bottom sheet, confirmation dialog, popup.
- `Menu`: Commands, or choices of which one holds, shown in place, from a button of its own or from a target. Also called dropdown, context menu, right click.
- `Popover`: A surface anchored to a control, on a side of it or docked at the keyboard edge. Also called tooltip, floating panel.
- `Peek`: A preview or menu opened from a pressed item, as a popover or, on a phone, a sheet.
- `Drawer`: A panel that slides in from the start or end edge.
- `Bar`: The top or bottom bar of a screen, with leading and trailing controls.
- `Toolbar`: A row of controls that act on the same content.
- `Message`: One turn of a conversation by a registry speaker.
- `Composer`: Writes and sends a message, queues one while work runs, and stops that work. Also called chat input, message box.
- `Decision`: Asks the person to approve a request or answer a question, with its options as buttons. Also called approval card.
- `Code`: Source code, a diff or a log, set in the mono face.
- `VirtualList`: A long list that renders only what is visible, anchored at its start or its end. Also called infinite scroll, windowing, long list.
- `DocumentFrame`: Shows a separate document, isolated from the app.
- `Table`: Rows of cells under labelled columns, optionally sortable. Also called data grid.
- `Tabs`: A strip of open documents to switch between; not navigation.
- `Key`: One key of an on-screen keyboard row, a character or a function key, that keeps the editor's focus.
- `Sash`: A bar dragged, or moved by keys, to resize the panes beside it. Also called split pane, resizer.
- `FileDrop`: Takes files dropped on it or picked through it. Also called file upload, file picker, dropzone, drag and drop.

Larger parts that a renderer loads on demand:

- `markdown`: Rendered markdown, from a renderer's ./markdown subpath.
- `terminal`: A terminal's screen, from a renderer's ./terminal subpath.
- `editor`: A code editor, from a renderer's ./editor subpath.

<!-- index:end -->

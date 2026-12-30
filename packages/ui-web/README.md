# @keel-kit/ui-web

## Purpose

Render the ui-contracts primitives in React DOM. A checked theme supplies visual values and recipes. A registry supplies the app's row actions, state words, speakers and icons.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges. Install matching peers together.

```sh
pnpm add --save-exact "@keel-kit/ui-web@$UI_WEB_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/theme@$THEME_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/result@$RESULT_VERSION" react@19.3.1 react-dom@19.3.1 lucide@1.90.0 zod@4.6.7
pnpm add -D --save-exact @types/react@19.3.3 @types/react-dom@19.3.0
```

## API

Import the stylesheet once. Create the component set outside render and mount one provider per document, inside copy's provider. This browser example uses in-memory choices and data labels. Pass your copy namespaces for translated messages.

```tsx
import "@keel-kit/ui-web/styles.css";
import { createRoot } from "react-dom/client";
import { CopyProvider } from "@keel-kit/copy/react";
import { uiCopy } from "@keel-kit/ui-contracts";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi } from "@keel-kit/ui-web";

const ui = createUi(SAMPLE_REGISTRY);
const preferences = memoryPreferenceStore();

function Reading() {
  const { set } = ui.useThemeChoice();
  return <ui.Page title={{ data: "Reading" }}>
    <ui.Inset space={4}>
      <ui.Stack gap={3}>
        <ui.Text role="title1" text={{ data: "Reading" }} />
        <ui.Button label={{ data: "Dark mode" }} onPress={() => set({ mode: "dark" })} />
      </ui.Stack>
    </ui.Inset>
  </ui.Page>;
}

createRoot(document.getElementById("root")!).render(
  <CopyProvider namespaces={[uiCopy]} defaultLocale="en">
    <ui.UiProvider themes={harnessThemes} preferences={preferences} form="desktop">
      <Reading />
    </ui.UiProvider>
  </CopyProvider>,
);
```

`createUi(registry)` returns `WebUi<R>`. Use the PascalCase names in ui-contracts, including `KeyValue`, `VirtualList` and `StatusMark`. The neutral props take ReactNode for content. `ShellFrame` keeps a dock mounted through hidden, home, sheet and panel modes. Pass form from the shell and supply the keyboard inset once. A Page owns scrolling. Give a list `host="ancestor"` within a Page or `host="self"` in a bounded slot. Keep item keys stable across prepends. Use `anchor="end"` to follow new content until the reader scrolls away. An open Decision that is higher than the list is shown from its beginning. Change `endRequest` to return to the end and resume following, for example by passing the number of local sends. For a long list with controls in every item, `tabFrom` names the first item whose controls are Tab stops. The arrow keys lead to the others. `skip` puts a stop in front that leads past the list, and `jump` a button over its end. `showItem` with the key of an item brings that item on screen and gives it the focus. Pass a new object to ask again.

`useAnchor()` returns a callback ref and an AnchorRef. Attach the ref to an existing element or pass the anchor to an anchorable primitive. `useAnchorActions()` gives timed highlight and scroll commands. `useNotices().show({ message: { data: "Saved" } })` shows a toast: an icon, the words and an action on one line. It stays 5 seconds, or 10 with an `action`. Another toast evicts it. Hover and focus pause its timer. `show` returns a function that takes the toast away when it is not true any more. It stands in the middle of the largest Page, clear of the composer, of an open layer and of the control in focus. On a phone it stays at the bottom, on top of a sheet that rises there. When a layer leaves it no room, it waits out of sight and its time stands still. In a low window it also waits for an open card. In an open dialog or sheet its action is one of the stops of the Tab key.

A Button without a `variant` is a `primary` one. Give a pane one of these for its main action, and the others `secondary`, `quiet` or `link`. For one that opens a Popover, pass `expanded` with the state of that Popover and give both the same anchor. The button then has the sign for it behind its label, tells a screen reader what it opens and whether that is open, and a press on it closes the Popover again.

A Notice shows the icon of its tone. Draw one with `placement="page"` inside a Page and it stands at the bottom edge of that page. The text does not move. One shows at a time, the one that came last. The others wait until it is gone, and the next one comes when the pointer has left that place, so no button slides under a click. The hint of a mode, without a `tone` and without a close button, lets the others go first. A long text scrolls, and the buttons stay in view. On a page lower than 480 px the text has two lines, and a notice waits while a card or a toast is open. Closing one leaves the focus in the page.

Give a Menu a `trigger` and it brings its own quiet button with a caret, opens above or below it and returns focus on close. With `value` its items are choices with a check mark, and it opens on the chosen one. An item's `hint` is a second line. Give it children to open it from a target instead, as under [context menus](#context-menus). Without either the menu is open where you mount it.

```tsx
<ui.Menu label={{ data: "Sort by" }} trigger={{ label: { data: "Newest" } }} value="new"
  items={[{ id: "new", label: { data: "Newest" } }, { id: "name", label: { data: "Name" }, hint: { data: "A to Z" } }]}
  onSelect={sortBy} />
```

Pass `controls` to a Composer to put controls under the draft, in one row with its buttons. The draft then takes the full width. While its `state` is working and it has `onStop`, the round button is Stop as long as the draft is empty. With a draft it is Send, with Stop beside it. `paused` names the one that cannot be used for a moment. It is dimmed and marked with `aria-disabled`, and keeps its place and the focus.

| Entry | Usage |
|---|---|
| `./vite` | Add `themePlugin({ themes, storageKey: "ui-theme" })` to Vite plugins. The first theme supplies the boot script. Allow its inline styles and script in the page policy. |
| `./catalog` | Render `<Catalog themes={themes} />` on `CATALOG_PATH` (the /catalog route) in a separate document. Choose a theme, mode, form and specimen. Transient specimens display their interaction instructions. |
| `./markdown` | `<Markdown streaming>{draft}</Markdown>` renders Markdown and highlights known fenced languages with the resolved theme. A link opens in a new tab, and the menu around it offers to open or copy it. The module also accepts Markdown text as a prop and exports Code with language and text props for chat content. |
| `./editor` | `<Editor label={label} value={text} onChange={setText} />` mounts CodeMirror. Set readOnly for a viewer. |
| `./preview` | Render ReportPreview with authorized text sections and table rows. Filter before rendering. The generated `srcdoc` escapes text, has an empty sandbox grant list and blocks remote resources. The preview loads independently of [the editor](../report-ui/README.md#install). |
| `./terminal` | `<Terminal label={label} value={output} onData={send} onResize={resize} />` mounts xterm with WebGL where available. Pass cumulative output. The app owns the connection. |
| `./styles.css` | Layered primitive rules shared by all themes. Load before rendering. |

`useTouch()` tells whether a finger points, so an app gives no hint about keys there.

Load content entries with dynamic imports when first needed. Keep the provider above them.

### Sheets, drawers and the shell frame

A Sheet is a dialog in the middle of a wide screen and rises from the bottom of a phone. It has a title, a close button when it may be dismissed, and one row of buttons that stays in view. Pass the buttons as `actions` and put the main one last.

```tsx
<ui.Sheet open={open} kind="modal" initialFocus="first" title={{ data: "Options" }} onDismiss={close}
  actions={<ui.Button label={{ data: "Done" }} variant="primary" onPress={close} />}>
  <Options />
</ui.Sheet>
```

Settings stand in a `Section`, one to a line. A `Switch` in it has its label in front and the control at the end. Pass `labelled` to a `Segmented` for the same line with a choice.

```tsx
<ui.Section label={{ data: "Display" }}>
  <ui.Segmented labelled size="sm" label={{ data: "Colours" }} value={mode} options={modes} onChange={setMode} />
  <ui.Switch label={{ data: "Show tides" }} checked={tides} onChange={setTides} />
</ui.Section>
```

Use `placement="side"` for content a person needs beside the page. On a wide screen the page then stays in use. Drawn inside a `ui.Page` it is a column of 320 px beside the content, with its own title, close button and scroll. The column is a part of the page and no dialog. Tab goes on to the rest of the page, and Escape closes the column from inside. The content keeps at least 420 px. Without that room the same sheet lies over the end of the page and keeps the Tab key. `size` and `detents` only matter when the sheet rises from the bottom.

A one-line Field with `focusOnMount` opens with its value selected, so typing replaces it. `maxLength` is the most characters a Field takes. It says so once they are used up. A multiline Field grows with its text.

A Drawer has its own title and close button. Opening a sheet, a drawer or a popover moves focus into it. For a popover beside a text that somebody writes in, set `initialFocus="none"`. The caret then stays, the next Tab goes into the popover, and Escape closes it from the text too. Closing returns focus to the control that opened it. When that is gone, the focus goes to what stands in its place in the same part, else to the part itself: a card, a row or a sheet. In a whole pane it goes to the text or the message box, not to a button nearby. After a tap the pane itself takes it, so no keyboard comes up. The same holds for a control that is removed while it has the focus. One that turns off after it was pressed keeps the focus until the person moves on. You need no code for this. The focus ring shows after a key was used, never after a click, also when code moved the focus. A popover goes with its anchor when the page scrolls. When the anchor is out of sight, it stays at the edge where the anchor went. It stays inside the window and the Page that its anchor is on, so it does not cover the pane beside it. It takes the side it was given where it fits, else the one with more room, and scrolls when that is too low. With less than 220 px it lies over a part of its anchor. When a command in a Menu target takes its own button away, the focus stays on that target.

An EmptyState of the kind `loading` shows its title after a short wait, so quick loads do not flash. As the only content of a Page or a filling Stack it stands in the middle.

Pass the app's stack as `layers` to UiProvider and Back closes the top layer. app-shell's `useProviderProps()` supplies it. Without it nothing listens to Back. A `scoped` provider ignores it. Call `ui.useLayer({ kind: "overlay", dismiss })` for a layer you draw yourself, and pass null while it is closed.

`ShellFrame` measures its own space. `dockWidth` is the width the panel asks for, and `mainMin` is what the main pane keeps. Give it a `divider` with a label, a range and `onResize`, and it draws the handle and limits it to the room there is. The main pane is never narrower than the other one. Tab leads through the panes as they stand on the screen. In the document they keep their order, so a swap keeps the scroll position and a running preview, and a screen reader reads the page before the dock.

## Seams

DocumentFrame blocks URL loads by default. To enable a trusted HTTP or HTTPS document, set `trustDocument` on UiProvider. The callback receives the resolved URL. Approve only controlled endpoints that prevent untrusted redirects and enforce a restrictive Content Security Policy on the final response. The sandbox alone permits subresource requests. Use ReportPreview for untrusted text. It projects the active color scheme and type tokens into an isolated document without requesting fonts.

Supply `themes`, `preferences` and `form` to UiProvider. The preference store loads and saves a ThemeChoice. The first theme is the fallback. The provider projects the selected theme onto the document root. Optional `UiProviderProps` override the viewport, media preferences, keyboard slot, fonts, material host, haptics, frame scheduler, clock, formatter, layer stack and scroll memory. The default formatter follows CopyProvider. Set `--ui-device-corner` when the host knows its screen radius. Web browsers do not reliably expose that measurement.

### Embedded previews

Mount a second `ui.UiProvider` with `scoped` to keep theme attributes, overlays and notices inside its subtree. For an interactive specimen put the provider directly inside a bounded scrolling frame and pass `preview={{ slow, still, opaque }}`. The frame supplies the visible height. The specimen keeps its own scrim and focus targets while the surrounding editor stays interactive. The catalog entry exports `SampleFrame` for this layout and `Scale` and `SeedInput` for editing values.

Use a single `ui.Sheet` with `detents={["medium", "large"]}`. Feed the detent from `onDetent` back into `size` to synchronize content with the destination. Dragging takes over the running spring. Give a popover and its trigger the same anchor from `ui.useAnchor()` so closing can return focus.

Press feedback, sheet settling and popover entry use the theme pace. Set `slow` for half speed or `still` to skip motion. Set `opaque` to preview solid materials. The preview preserves stricter system preferences. Remount the specimen to replay entry motion.

### Keyboard and full-screen layouts

The phone ShellFrame follows the visible viewport. For a custom full-screen app, opt in with `<ui.UiProvider viewportFrame ...>` and give the inner stack or host 100% height. Let the transcript own scrolling. Keep safe-area padding inside that host. Embedded apps can leave the option off to retain normal document scrolling.

On a mobile keyboard reveal, the browser can shrink and pan the visible viewport at the same time. Its visible height is `--ui-height` and its editing pan is `--ui-viewport-top`. After blur the frame continues following the reveal pan until the viewport settles. This keeps a tapped control under the pointer through the click. The keyboard slot reports the full lift through `--ui-keyboard`. A fixed overlay anchored to the layout viewport uses `--ui-viewport-bottom` for the remaining gap after pan. A host already sized to the visible height needs no further keyboard padding.

## Testing

Install `@testing-library/react@16.3.3` and `@testing-library/dom@10.4.2` for `./testing/harness`. Use `webHarness({ registry, themes })` with ui-conformance, which documents browser setup. The entry also exports `harnessThemes`. Call `renderApp(node, ctx, { namespaces })` to exercise a composed surface. Set `provider: false` when that node already owns UiProvider. Unmount the returned specimen after each test. The browser suite exercises Chromium and WebKit. Physical keyboard geometry and gesture timing still need device measurement.

## Lessons

Keep overlays outside filtered surfaces. Register each live material with its own handle. When the bottom edge is pinned, correct layout changes before paint and separately watch for later size changes. Preserve the reader's visible item while they are away from the edge.

The catalog subpath exports specimen for mounting a catalogue entry with its real props and driveSpecimen for replaying its state with a host clock and gestures. The local guide illustrates both. The root webFrames export is the renderer’s default animation frame scheduler, suitable for a chat binding.

### Quiet surfaces

Put an app's navigation in `<ui.Stack rail>`. Its headings, buttons and rows start on one edge, in a side rail and in a drawer. A `paper` Page is one sheet, such as a document. It has the ground of the chat beside it, and so has the bar above it in a ShellFrame. In a Bar, a Tag and Text right behind the title stand beside it, and the rest stands at the end. Below 560 px they are a second line under the title, and the bar keeps its height. A Text there with an `expanded` Button in it is that second line at every width. `useNarrow()` tells what stands in the bar about that, so it can say the same in less room. The title gives way to those words, never the other way round. A `steady` Inline keeps the height of its small buttons when they go. In a `spread` one the first child stands at the start and the rest at the end, on a line of their own when the pane is narrow. Labels of buttons and tags, table cells and values stay whole down to 280 px: a row wraps between its items, or a label ends in an ellipsis. Addresses in running text may still break. `inline` on an Inset sets another space at the sides than above and below. A quiet button that shows only an icon has the colour of quiet text. Bars have one height across panes and shrink on scrolling only in the phone form. A bar follows its own pane, also in an arrangement of your own where each pane has one. A Tag takes a `tone` for a state and a `color` for data, which shows as a dot. A Notice moves its action under the text when it runs out of width. `other` gives it a second action, ahead of the first. A toast stands in the middle and above a composer it would cover.

### Context menus

Pass a target as Menu children. The same items appear through right-click, the More button, Shift+F10 or the menu key. Set `more="on-demand"` where many targets stand together, such as rows and messages. The button then shows on hover, on focus and while its menu is open. On touch it always shows beside a row. With `layout="block"`, as on messages, only the last one shows it, and any other after a tap, so that it takes no room. It is no Tab stop. Arrow right leads to it from the last control of the target, and Arrow left or Escape back. Text fields, search, the composer and the code editor have no button.

With a mouse the menu opens at the pointer, also in a narrow window. On a phone every menu, also that of a `trigger`, is a sheet with its label as the title. A touch screen shows no shortcuts. Undo and Redo stand first, so entries that come and go never move them. Pass `disabled` for an entry that does not apply right now instead of leaving it out. From the keyboard it opens beside the caret or selection on the first command that works. Arrow keys wrap. Escape dismisses the menu and restores focus.

```tsx
<ui.Menu label={{ data: "Item actions" }} surface="item"
  items={[{ id: "copy", label: { data: "Copy name" }, copy: "Sample" }]}>
  <ui.Text text={{ data: "Sample" }} />
</ui.Menu>
```

Set `UiProvider.menuPolicy` to a pure function of the surface name and commands. It reaches every menu that names a `surface`, including the renderer's own text menus. Return an ordered array to add, remove, reorder or replace commands. Use stable, unique IDs and recheck permissions when running commands. Return an empty list to remove the trigger or `"native"` to leave context gestures to the browser and keep More.

The renderer's own words, from Cut and Paste to Send and Close, are the copy namespace `uiCopy` of ui-contracts. Register it with CopyProvider. UiProvider throws on mounting without it. Replace a word with a copy pack.

Text fields, search, the composer and the optional code editor include cut, copy, plain text paste, select all, undo and redo. Text selected elsewhere in a menu's target can be copied, and a link or image in it brings its own commands. The browser clipboard is used only on invocation. Cut deletes the selected text after copying succeeds, and the browser's own undo takes a cut or paste back. A stale selection cancels insertion or deletion. For spelling suggestions or clipboard restrictions, hold Shift and right-click or choose the browser menu command and right-click the same target again.

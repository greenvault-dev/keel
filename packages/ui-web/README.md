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
  <CopyProvider namespaces={[]} defaultLocale="en">
    <ui.UiProvider themes={harnessThemes} preferences={preferences} form="desktop">
      <Reading />
    </ui.UiProvider>
  </CopyProvider>,
);
```

`createUi(registry)` returns `WebUi<R>`. Use the PascalCase names in ui-contracts, including `KeyValue`, `VirtualList` and `StatusMark`. The neutral props take ReactNode for content. `ShellFrame` keeps a dock mounted through hidden, home, sheet and panel modes. Pass form from the shell and supply the keyboard inset once. A Page owns scrolling. Give a list `host="ancestor"` within a Page or `host="self"` in a bounded slot. Keep item keys stable across prepends. Use `anchor="end"` to follow new content until the reader scrolls away.

`useAnchor()` returns a callback ref and an AnchorRef. Attach the ref to an existing element or pass the anchor to an anchorable primitive. `useAnchorActions()` gives timed highlight and scroll commands. `useNotices().show({ message: { data: "Saved" } })` shows a toast. Another toast evicts it. Hover and focus pause its timer.

| Entry | Usage |
|---|---|
| `./vite` | Add `themePlugin({ themes, storageKey: "ui-theme" })` to Vite plugins. The first theme supplies the boot script. Allow its inline styles and script in the page policy. |
| `./catalog` | Render `<Catalog themes={themes} />` on `CATALOG_PATH` (the /catalog route) in a separate document. Choose a theme, mode, form and specimen. Transient specimens display their interaction instructions. |
| `./markdown` | `<Markdown streaming>{draft}</Markdown>` renders Markdown and highlights known fenced languages with the resolved theme. The module also accepts Markdown text as a prop and exports Code with language and text props for chat content. |
| `./editor` | `<Editor label={label} value={text} onChange={setText} />` mounts CodeMirror. Set readOnly for a viewer. |
| `./preview` | Render ReportPreview with authorized text sections and table rows. Filter before rendering. The generated `srcdoc` escapes text, has an empty sandbox grant list and blocks remote resources. The preview loads independently of [the editor](../report-ui/README.md#install). |
| `./terminal` | `<Terminal label={label} value={output} onData={send} onResize={resize} />` mounts xterm with WebGL where available. Pass cumulative output. The app owns the connection. |
| `./styles.css` | Layered primitive rules shared by all themes. Load before rendering. |

Load content entries with dynamic imports when first needed. Keep the provider above them.

## Seams

DocumentFrame blocks URL loads by default. To enable a trusted HTTP or HTTPS document, set `trustDocument` on UiProvider. The callback receives the resolved URL. Approve only controlled endpoints that prevent untrusted redirects and enforce a restrictive Content Security Policy on the final response. The sandbox alone permits subresource requests. Use ReportPreview for untrusted text. It projects the active color scheme and type tokens into an isolated document without requesting fonts.

Supply `themes`, `preferences` and `form` to UiProvider. The preference store loads and saves a ThemeChoice. The first theme is the fallback. The provider projects the selected theme onto the document root. Optional `UiProviderProps` override the viewport, media preferences, keyboard slot, fonts, material host, haptics, frame scheduler, clock, formatter and scroll memory. The default formatter follows CopyProvider. Set `--ui-device-corner` when the host knows its screen radius. Web browsers do not reliably expose that measurement.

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

### Context menus

Pass a target as Menu children. The same items appear through right-click, the visible More button, Shift+F10 or the menu key. Arrow keys move between enabled commands. Escape dismisses the menu and restores focus. Peek keeps the commands within the viewport and uses a sheet on phones.

```tsx
<ui.Menu label={{ data: "Item actions" }} surface="item"
  items={[{ id: "copy", label: { data: "Copy name" }, copy: "Sample" }]}>
  <ui.Text text={{ data: "Sample" }} />
</ui.Menu>
```

Set `UiProvider.menuPolicy` to a pure function of the surface key and default commands. Return an ordered array to add, remove, reorder or replace commands. Use stable, unique IDs and recheck permissions when running commands. Return an empty list to remove the trigger or `"native"` to leave context gestures to the browser and keep More. Pass host copy labels in `menuLabels` to override the built-in words.

Text fields, search, the composer and the optional code editor include cut, copy, plain text paste and select all. The browser clipboard is used only on invocation. Cut deletes the selected text after copying succeeds. A stale selection cancels insertion or deletion. For spelling suggestions or clipboard restrictions, hold Shift and right-click or choose the browser menu command and right-click the same target again.

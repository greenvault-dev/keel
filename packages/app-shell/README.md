# @keel-kit/app-shell

## Purpose

Define routes and navigation once. Keep the composer mounted as the device moves between a home conversation, a phone sheet and a desktop panel.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges. For the web renderer add its theme, icon and token peers. Register the app namespaces, `shellCopy` and the renderer's `uiCopy` with CopyProvider.

```sh
pnpm add --save-exact "@keel-kit/app-shell@$APP_SHELL_VERSION" "@keel-kit/ui-web@$UI_WEB_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" zod@4 react@19 react-dom@19
```

## API

In a web entry, construct the app and navigator outside React. The example uses an app-owned `Home` page, `Chat` component, registry, keyboard slot, themes and preference store.

```tsx
import { defineApp, routeCodec, shellCopy } from "@keel-kit/app-shell"
import { createShell } from "@keel-kit/app-shell/react"
import { createHistoryNavigator, sessionScrollMemory } from "@keel-kit/app-shell/web"
import { msg } from "@keel-kit/copy"
import { CopyProvider } from "@keel-kit/copy/react"
import { uiCopy } from "@keel-kit/ui-contracts"
import { browserStorage, widthFormSource } from "@keel-kit/device/web"
import { createUi } from "@keel-kit/ui-web"
import "@keel-kit/ui-web/styles.css"

const ui = createUi(registry)
const title = msg(shellCopy, "navigation")
const app = defineApp({
  id: "reader", home: "home", history: "pages",
  domains: [{
    id: "main", group: { id: "library", order: 0, title },
    pages: [{ id: "home", path: "/", title, nav: true, order: 0 }],
    components: { home: Home },
  }],
  chat: { title: msg(shellCopy, "chat"), placement: { phone: "home", desktop: "dock" } },
})
const navigator = createHistoryNavigator({ codec: routeCodec(app), mode: app.history, home: app.home })
const storage = browserStorage("session")
const shell = createShell({
  app, ui, navigator, form: widthFormSource(), slot, storage,
  ...(storage ? { scroll: sessionScrollMemory(storage) } : {}),
})
function Root() {
  const device = shell.useProviderProps()
  return <CopyProvider namespaces={[uiCopy, shellCopy]} defaultLocale="en">
    <ui.UiProvider {...device} themes={themes} preferences={preferences}>
      <shell.AppShell chat={<Chat />} />
    </ui.UiProvider>
  </CopyProvider>
}
```

A page receives `PageContext`. Use `open` with route parameters and search values, or `back` with a fallback page. Back closes what lies over the page first, see [Back and layers](#back-and-layers). Attach the composer in an effect with `shell.useChatDock().attach` and return the cancel function. Use the handle to focus the composer after reveal. Use `useAside` for secondary content. Render `SettingsPage` from your settings route to collect domain sections.

## Seams

Pass nav sources for changing entries and `productEventsFromFeed` for live data. The history navigator installs its popstate listener and releases it on dispose. Gate deep links with a BootResolver and await navigator.ready in bootApp. A transient failure leaves the URL intact. Let the notice offer the supplied retry. Install capture belongs in beforeRender. Pass the shortcut hook a key subscription that ignores editing fields and cancels handled chords.

Use `PageBoundary` from the React entry for independent pane recovery. Pass a fallback node or a function receiving a retry callback. An optional `report(error)` receives the original error.

## Side panels

Use `canRestoreFocus(window)` from the web entry before restoring a caret. This preserves focus on an active input and avoids opening a touch keyboard on load.

A host with its own route controller can pass `page`, `header`, `navigation`, `dockMode` and `onDockDismiss` to AppShell. The shell still manages the divider, stored width, form and keyboard inset. Open your own drawers and dialogs with `ui.Drawer` and `ui.Sheet`.

Pass `panelSide="left"` or `"right"` and `panelContent="page"` or `"dock"` to AppShell. In panel mode the named surface occupies the narrower pane. A dock on the right is the default. Changing the arrangement preserves the page and composer instances. Leave the dock mounted through phone, home and panel changes.

The divider between the panes can be dragged. Arrow keys move it 16 px, or 64 px with Shift. Home gives the panel its narrowest width and End its widest. Enter or a double click brings back the opening width. The divider stops where the other pane reaches its own minimum, and at the middle at the latest, so the main pane is never the narrower one. Its limits follow the window. Assistive technology calls it Resize panes. `dividerLabel` gives it a name of your own, such as Resize report and chat.

`paneWidths` sets a range and an opening width for each content. The width a person chooses is stored per content. A content without a range uses `PANE_WIDTHS` from ui-contracts: a dock opens at 380 px, a page at 540 px. In a window too narrow for both minimums the two panes give way in the same proportion.

When a pane goes or comes and the control in focus goes with it, the focus moves to the last button of the header still on screen. Put the way back there.

```tsx
<shell.AppShell
  panelContent="page"
  paneWidths={{ page: { min: 420, max: 900, initial: 560 }, dock: { min: 340, max: 640, initial: 380 } }}
/>
```

For a custom ShellFrame, spread `shell.usePanel({ panelContent, paneWidths, dividerLabel })` on it. It returns `dockWidth`, `mainMin` and `divider`, and the frame draws the divider.

## Back and layers

Spread `shell.useProviderProps()` on UiProvider. Its `layers` is the app's one stack of what lies over the page. Every sheet, drawer, menu and popover joins it while open. Back closes the top one and leaves the page and its history alone, also on the first page of the app. A layer with `dismissible={false}` keeps Back from doing anything. For a layer you draw yourself call `ui.useLayer({ kind: "overlay", dismiss: close })`, and pass null while it is closed.

A panel beside the page is layout. Back does not close it.

## Testing

Use `describeNavigatorConformance` with routes from `ROUTE_TABLE` and `describeNavSourceConformance` with a source and change function. Both take a runner from the matching `@keel-kit/contract-kit`. The fakes are `memoryNavigator` and `memoryNavSource` under `/testing/navigator` and `/testing/nav-source`.

## Lessons

Keep one dock and change its presentation around it. Mounting separate phone and desktop conversations loses drafts and focus on resize. Closing a layer must not cost a history entry: the browser has already moved when it reports Back, so the navigator moves forward again. Writing over the entry it landed on would lose the earlier page. Use pages for normal route history and dismiss-only when the URL projects the current selection.

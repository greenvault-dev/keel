# @keel-kit/workspace

## Purpose

Compose a task list, a saved document library, a report and a conversation. Each document has a shared working draft. Task and library entries retain their own selection, mode and reading position. A saved revision can open without a chat session.

## Install

Choose exact compatible versions for the workspace and its peers. Use the same source revision across the toolkit when building from the repository. Add the renderer and its peers separately. The [web example](../../tools/workspace-example) supplies a rich text editor, an isolated preview and a local host.

```sh
pnpm add --save-exact "@keel-kit/workspace@$WORKSPACE_VERSION" "@keel-kit/documents@$DOCUMENTS_VERSION" "@keel-kit/report-ui@$REPORT_UI_VERSION" "@keel-kit/chat-ui@$CHAT_UI_VERSION" "@keel-kit/chat-state@$CHAT_STATE_VERSION" "@keel-kit/app-shell@$APP_SHELL_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/installable@$INSTALLABLE_VERSION" "@keel-kit/agent-contract@$AGENT_CONTRACT_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/base@$BASE_VERSION" react@19.3.1
```

For a standalone list, import `createLibrary` and `workspaceCopy` from `@keel-kit/workspace/library`. Use `useLibrary(tasks, subscribe?)` to read and refresh the index. The library entry needs React, copy, documents and ui-contracts with their peers, plus your renderer. It accepts a library value and task and document callbacks. The composed entry adds app-shell, device, base, installable, report-ui, chat-state and chat-ui.

## API

Create one binding per signed-in principal outside the render loop. Supply the shell's form and keyboard sources, scoped session storage, the report binding and a registered chat renderer. Install `workspaceCopy`, `reportCopy`, `chatCopy` and `shellCopy` in the copy provider. Spread `useProviderProps()` into the UI provider above the workspace.

```tsx
import { createReportUi } from "@keel-kit/report-ui"
import { guardReload } from "@keel-kit/installable/web"
import { createWorkspace, workspaceRoutes } from "@keel-kit/workspace"
import { workspaceHistory, canRestoreFocus } from "@keel-kit/workspace/web"

const routes = workspaceRoutes({ appId: "writing", page: "desk", path: "/desk" })
const navigator = workspaceHistory(routes)
const { PersistedReport } = createReportUi(ui, {
  ids, Editor, Preview, hold: guardReload(window, holds),
})
const { Workspace, useProviderProps } = createWorkspace({
  host, routes, navigator, ui, holds, form, slot, storage,
  PersistedReport, chat,
  canRestoreFocus: () => canRestoreFocus(window),
})

function Reports() {
  const provider = useProviderProps()
  return <ui.UiProvider {...provider} themes={themes} preferences={preferences}>
    <Workspace readOnly={!access.write} hideSource={!access.history} />
  </ui.UiProvider>
}

function showRevision(documentId: string, revisionId: string) {
  navigator.go(routes.target({ taskId: null, documentId, revisionId }, "report"))
}
```

Pass the same routes to the workspace and navigator. `routes.app(component)` supplies the shell manifest, `routes.task(id)` opens a task, and `routes.target(key, pane, approvedId)` opens a document. Supply an app-shell `codec` to `workspaceRoutes` for custom URLs. Without configuration, `workspaceApp(component)`, `workspaceRoute(key)` and `workspaceHistory()` use the workspace page at the root path. Dispose the navigator and host subscriptions when the binding leaves service. The workspace binding also returns `Library` and `Chat` for separate mounts. The [report binding](../report-ui) provides the editor and comparison surfaces independently.

### Choose the arrangement

The controlled `layout` prop defaults to a main report, chat on the right and a visible task list. Swap the main surface, move the side panel or hide the list independently. Keep the same binding and component instance across changes. App-shell places and resizes the panel. On narrow screens the active pane determines what stays visible. **Tasks** opens the library when the list is hidden.

```tsx
<Workspace layout={{ main: "chat", secondarySide: "left", rail: true }} />
```

### Compose a different view

Call the binding’s `useWorkspaceController` once. It supplies the current route, authorized index, open task, report and conversation props, source requests and navigation actions. The default composition uses the same hook. The report surface owns the writer and loads the shared reading position. Keep it mounted when hiding it. Preserve both slots to retain selection, scroll and pending writes.

```tsx
const { useWorkspaceController, Report, Conversation, Layers, Rail } = createWorkspace(options)

function Workbench() {
  const controller = useWorkspaceController({ readOnly: !access.write })
  return <>
    <aside><Rail controller={controller} /></aside>
    <main><Report controller={controller} landmark="region" /></main>
    <section><Conversation controller={controller} /></section>
    <Layers controller={controller} />
  </>
}
```

Give each area a bounded height and place it with your layout system. `Layers` presents the task drawer, options, name form and source. A custom switcher calls `controller.switchPane("report")` or `controller.switchPane("chat")`. Use `controller.show({ kind: "tasks" })` when navigation is offscreen. The [single-pane example](../../tools/workspace-example/src/workspace-app.tsx) puts navigation below the content and supplies a different theme, copy pack and URL codec.

Right-click a task, document or output link, press Shift+F10 or use its visible menu. The menu exposes available operations, including opening the exact request for a saved revision or pending change. The renderer’s `menuPolicy` can customize the `task`, `document` and `output` surfaces, or preserve browser context handling. A standalone library accepts a registry row kind as the second argument to `createLibrary` for icon and detail rows.

## Seams

The host supplies authorized `TaskIndex`, `DocumentStore`, `ResumeStore` and `OriginResolver` adapters, a `chat(sessionKey, documentId)` binding to the session’s stable `ChatStore` with dispatch scoped to the open document, and a document update subscription. Its optional `createTask` returns the new task with a document. The optional `Options` component receives the current document ID and a close action. Access flags control presentation. Enforce every permission again on the host.

Supply `link(route)` to `createWorkspace` to enable copy-link actions. Optional `host.rename(target, id, title)` updates the task or the reader’s library label. This leaves saved and approved copies intact.

Keep the standard ask fold when supplying chat products. Use `DocumentOutputSchema` from `@keel-kit/documents/tasks` to validate the product row. It carries `type: "document.output"`, `documentId`, `revisionId`, the one-based `revisionNumber`, `title` and `kind` of `saved` or `proposed`. Saved output opens its exact revision. Proposals open the working draft. Include the proposal’s `changeId` and base revision for its source action. A source lookup checks the document and revision against the session key, turn ID and prompt item ID. The workspace drops the excerpt on dismissal or loss of history access.

## Testing

From the repository root, run `pnpm exec vitest run packages/workspace/test` for route isolation. The [report binding](../report-ui) covers competing drafts and interrupted writes. Start the local authoring host with `pnpm --filter @keel-kit/workspace-example dev`. Append `?surface=library`, `?surface=chat`, `?surface=editor`, `?surface=preview` or `?surface=comparison` to open an individual surface.

## Lessons

Bind one report UI per principal. All routes to a document share its writer, including a failed checkpoint awaiting retry. The report binding holds managed reloads and requests a browser prompt while writes are outstanding. Reading positions remain distinct across tasks and versions.

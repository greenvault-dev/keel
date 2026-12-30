# @keel-kit/workspace

## Purpose

Compose a task list, a saved document library, a report and a conversation. Each document has a shared working draft. Task and library entries retain their own reading position. A saved revision can open without a chat session.

An app that wants only a report beside a chat, without tasks and saved documents, does better with [report-ui](../report-ui) and [chat-ui](../chat-ui) directly. The [rows for what the assistant did](#show-what-the-assistant-did) work there too.

## Install

Choose exact compatible versions for the workspace and its peers. Use the same source revision across the toolkit when building from the repository. Add the renderer and its peers separately. The [web example](../../tools/workspace-example) supplies a rich text editor, an isolated preview and a local host.

```sh
pnpm add --save-exact "@keel-kit/workspace@$WORKSPACE_VERSION" "@keel-kit/documents@$DOCUMENTS_VERSION" "@keel-kit/report-ui@$REPORT_UI_VERSION" "@keel-kit/chat-ui@$CHAT_UI_VERSION" "@keel-kit/chat-state@$CHAT_STATE_VERSION" "@keel-kit/app-shell@$APP_SHELL_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/installable@$INSTALLABLE_VERSION" "@keel-kit/agent-contract@$AGENT_CONTRACT_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/base@$BASE_VERSION" react@19.3.1
```

For a standalone list, import `createLibrary` and `workspaceCopy` from `@keel-kit/workspace/library`, and `reportCopy` from `@keel-kit/report-ui/commands` for the words of a saved version. Register both with the copy provider. Use `useLibrary(tasks, subscribe?)` to read and refresh the index. The library entry needs React, copy, documents, report-ui and ui-contracts with their peers, plus your renderer. It loads no report parts and no editor. It accepts a library value and task and document callbacks. The composed entry adds app-shell, device, installable, chat-state and chat-ui.

## API

Create one binding per signed-in principal outside the render loop. Supply the shell's form and keyboard sources, scoped session storage, the report binding and a registered chat renderer. Install `workspaceCopy`, `reportCopy`, `chatCopy`, `shellCopy` and `uiCopy` in the copy provider. The binding returns its shell. Spread `shell.useProviderProps()` into the UI provider above the workspace.

```tsx
import { canRestoreFocus } from "@keel-kit/app-shell/web"
import { createReportUi } from "@keel-kit/report-ui"
import { guardReload } from "@keel-kit/installable/web"
import { createWorkspace, workspaceRoutes } from "@keel-kit/workspace"
import { workspaceHistory } from "@keel-kit/workspace/web"

const routes = workspaceRoutes({ appId: "writing", page: "desk", path: "/desk" })
const navigator = workspaceHistory(routes)
const reports = createReportUi(ui, {
  ids, Editor, Preview, hold: guardReload(window, holds),
})
const { Workspace, shell } = createWorkspace({
  host, routes, navigator, ui, holds, form, slot, storage,
  reports, chat,
  canRestoreFocus: () => canRestoreFocus(window),
})

function Reports() {
  const provider = shell.useProviderProps()
  return <ui.UiProvider {...provider} themes={themes} preferences={preferences}>
    <Workspace readOnly={!access.write} hideSource={!access.history} />
  </ui.UiProvider>
}

function showRevision(documentId: string, revisionId: string) {
  navigator.go(routes.target({ taskId: null, documentId, revisionId }, "report"))
}
```

Pass the same routes to the workspace and navigator. `routes.app(component)` supplies the shell manifest, `routes.task(id)` opens a task, and `routes.target(key, pane, approvedId)` opens a document. Supply an app-shell `codec` to `workspaceRoutes` for custom URLs. Without configuration, `workspaceRoutes()` and `workspaceHistory()` use the workspace page at the root path. Dispose the navigator and host subscriptions when the binding leaves service. The workspace binding also returns `Library` and `Chat` for separate mounts. The [report binding](../report-ui) provides the editor and comparison surfaces independently.

### Choose the arrangement

The controlled `layout` prop defaults to a main report, chat on the right and a visible task list. Swap the main surface, move the side panel or hide the list independently. A person can hide the second pane. It stays hidden from task to task until they show it or open something in it, and neither step is an entry for Back. Keep the same binding and component instance across changes. App-shell places and resizes the panel. On a phone the active pane fills the screen. The menu button in the header opens the tasks when the list is hidden.

```tsx
<Workspace layout={{ main: "chat", secondarySide: "left", rail: true }} />
```

A chat beside the report opens at 380 px and a report beside the chat at 540 px. Each remembers the width a person drags it to. `paneWidths` sets other ranges, for example `paneWidths: { report: { min: 480, max: 900, initial: 600 } }`.

### Fill the headers

Each pane has one line at the top: the title, what belongs to it, and a button to the other pane. All lines have the same height. The line of the report shows its state, one main action and its menu. On a phone the state stands under the title, and Save revision is in the menu. The report draws no line of its own there.

Pass a component in `headers` to put something else after a title. For the report it takes the place of the state, the action and the menu, so bring `ReportStatus` along if you still want them. Pass `false` to leave a line out. Its buttons go with it, so the second pane can no longer be hidden, and on a phone your app has to offer the way between the panes. `headers.rail` puts a heading above the tasks, such as the app's name. There is none without it.

```tsx
createWorkspace({ ...options, reports, headers: { report: ReportLine, rail: AppName } })

function ReportLine({ controller }: WorkspaceSurfaceProps) {
  const place = reports.usePlace(controller.report)
  return place && <>
    <reports.ReportStatus {...place} />
    <ui.Button label={{ data: "Share" }} onPress={share} />
  </>
}
```

`reports` is what `createReportUi` returned. To use a part of your own, hand it in under the same name, such as `{ ...reports, PersistedReport: MyReport }`.

### Set up the chat

`chat` takes the options of `createChatUi`, such as `content`, `products` and `toolFormats`. The workspace adds two. `composer` sets the placeholder, the send key and images. Without it the usual words and send key apply, and images are off. `emptyPlaceholder` stands in the message box while the report has no text, so that it can suggest something that works there. `empty` replaces the line a new conversation shows.

```tsx
chat: {
  content, scheduler, speakerFor, chainCollapse: { afterSteps: 3 },
  composer: { sendKey: "mod-return", images: true, emptyPlaceholder: msg(appCopy, "askForDraft") },
  empty: <Examples />,
}
```

A person who may not write sees one line in place of the message box.

### List tasks and saved documents

New task stands above the list and the options below it, while the tasks and documents scroll between them. It calls `createTask` with the words “New task” in the language of the reader, opens what comes back and puts the focus into the message box. Give the task a better name once its first message is there. Return the same task again while nobody has used it, so that a second press leaves no empty one behind. The list keeps the order of `TaskIndex`, so return the newest task first.

Give the host `threads`, a `ThreadSource` of chat-state, and the list says what goes on in each task, in the words of `threadLine`: `Correcting the figures · 2 of 4`, `Needs your input`, `Stopped · 2 of 4 done` or `New answer`. A task that needs input also has an icon in the accent colour, and opens at its chat. While one that is not open needs input, the button that opens the list has a mark.

With `dispatch` on the host the menu of a row has Stop while the task works, and Continue after a stop or an interruption. Neither opens the task. `dispatch` is usually the transport of your chat stores, with the `meta` your app gives its messages. It must not count the conversation as seen. Continue is a message whose client ID comes from the log, so two presses send it once. When a command fails, a notice says so.

Without a workspace, hand `states` to `Library`, by session key. `taskState(thread, taskCommands(thread, dispatch, text))` from `@keel-kit/workspace/results` makes one from a conversation.

A document that belongs to a task is listed under Saved documents once it has a `revisionNumber`. Leave the number out until something was saved. The row names the version in `head` and opens it, so return the approved version if there is one, or else the last one that somebody saved. A version that a restore kept is no such version. With `approved` the row says so, as in `Revision 3 · Approved`. More than five saved documents fold behind their number. Opening one shows its task's chat beside it. The document is then the selected row, and its task in the list leads back to the draft.

### Show what the assistant did

A result of the kind `document.output` gets a row in the chat, in the answer that made it. The workspace draws it unless your app has a renderer for `document.` in `chat.products`.

- **A saved version** is a link that opens it.
- **The result of a task**, such as `Shift totals · Result`, is a link too. It opens the report as the task left it.
- **An edit** says how many places it changed. Show brings the report on screen, also when its pane is hidden, scrolls to the places and tints them. Undo takes back this edit only, and Redo brings it back. Pointing at the row marks the places while the pointer stays. Comments that lost their place to the edit get a row of their own, and Show opens the list at the first of them.
- **Suggestions** say how many wait. Show opens the first open one. Announce only those of the assistant. What the author suggests is in the report already.

A row follows the document. After an undo, from here or from the report, it says so. When the text is gone or every suggestion is accepted or rejected, it says that and offers nothing. When an accepted suggestion is undone, it waits again. A refused action shows its reason. Without write access there is no Undo and no Redo. When a row is there before the open report has heard of the edit, it loads the report and says nothing until then.

`useResults(output)` gives the same as data and plain functions, for a row of your own. This one keeps Undo behind a swipe. It needs a row kind for the results and an action for the swipe in the registry of the renderer:

```ts
import { defineIcons } from "@keel-kit/icons"
import { defineRegistry, uiWord } from "@keel-kit/ui-contracts"

export const registry = defineRegistry({
  icons: defineIcons({}),
  actions: {
    rename: { label: { data: "Rename" }, icon: "edit", tone: "accent", commit: "open", reversal: "retained" },
    remove: { label: { data: "Delete" }, icon: "delete", tone: "danger", commit: "confirm", reversal: "none" },
    undo: {
      label: uiWord("undo"), inverseLabel: uiWord("redo"), icon: "undo", tone: "accent",
      commit: "toggle", reversal: "inverse",
    },
  },
  rowKinds: {
    thread: { leading: ["rename"], trailing: ["remove"] },
    result: { leading: [], trailing: ["undo"] },
  },
  states: {},
  speakers: {
    person: { label: { data: "You" }, align: "end" },
    assistant: { label: { data: "Assistant" }, align: "start" },
  },
})
```

`thread`, `rename` and `remove` belong to the list of conversations. `trailing` puts Undo behind a swipe to the left. The commit `toggle` says that the action flips something and the row stays. With `remove` the row would leave the chat, and Redo with it.

```tsx
import type { ChatUi } from "@keel-kit/chat-ui"
import { DocumentOutputSchema } from "@keel-kit/documents"
import { createWorkspace, type WorkspaceOutputProps } from "@keel-kit/workspace"

type RowProps = WorkspaceOutputProps & Pick<ChatUi<typeof registry>, "ResultRow">

const { Workspace, Output, useResults } = createWorkspace({
  ...options,
  chat: {
    ...chat,
    products: {
      "document.": ({ data }, _, { ResultRow }) => {
        const { data: output } = DocumentOutputSchema.safeParse(data)
        return output && <Row output={output} ResultRow={ResultRow} />
      },
    },
  },
})

function Row({ output, ResultRow }: RowProps): ReactNode {
  const results = useResults(output)
  if (!results.length) return <Output output={output} />
  return results.map(({ actions = [], ...row }) => (
    <ResultRow
      key={row.id}
      {...row}
      kind="result"
      actions={actions.map((action) => {
        if (action.id === "undo") return { ...action, swipe: "undo" }
        return action.id === "redo" ? { ...action, menuOnly: true } : action
      })}
    />
  ))
}
```

A press on such a row runs its first action that is neither behind the swipe nor `menuOnly`. That is Show, which marks the places. After Undo there is nothing to show and only Redo is left. `menuOnly` keeps it in the menu of the row. Without that, a press would bring the edit back unasked.

The actions have the ids `show`, `undo` and `redo`. `Output` is the ready-made row, and the only one for a saved version or the result of a task. To act on a change from elsewhere, call `controller.showDraft(documentId)` and then a function of the report, such as `reports.openReport(host, documentId).show(changeId)`.

#### Show a task that a conversation started

A task can start another one. Write a `task.started` record (`TaskStartedSchema` of documents) into the log of the conversation that started it, and fold the prefix `task.` like `document.`. The chat then has a row for that task. Its title opens the task. It says what the task does now, with Open and with Stop or Continue as they fit. Once the task has finished, the row says how many places it changed and how many suggestions wait for a decision, such as `5 places · 3 suggestions`. What else came of it, such as `sent to Mira`, stands after that when `about(task)` on the host gives an `outcome`. Show leads to the places, or to the first suggestion where there are none, and Undo takes back all of its edits together, also those of several turns. It knows them by the `sessionKey` in the `origin` of each change. Where the task changed the same place twice, this Undo refuses and nothing changes. The rows in the chat of the task then undo them one by one, the newest first.

`useStartedTask(started)` gives this row as data and plain functions, for a place of your own. The function of the same name in `@keel-kit/workspace/results` works without a workspace and takes the conversation, the open reports, `open`, `dispatch` and `outcome` as options.

An edit has its row in the conversation that made it and in no other. The workspace draws what is in a log, so write `document.output` only into the log that the `sessionKey` of the change’s `origin` names, also when several tasks share the report. When a task has ended, `resultOutput` of documents gives the record for its result.

#### Show what a task may do

Under the name of a task with `startedBy` stands a small line with its state, in a wide pane too. A press opens the steps, what the task can change and can read, what it asks before, and how much of its limit is used. `documentIds` and `reads` of the task say the first two. The rest comes from `about(task)` on the host:

```ts
about: (task) => ({
  asksBefore: [msg(appCopy, "sending")],
  used: 0.6,
  limitAction: { label: msg(appCopy, "raise"), run: () => raise(task.id) },
})
```

Leave `used` out where there is no limit, and `limitAction` for a person who may not raise it. The action stands at the end of the chat once the limit was reached. A task without steps, access or a limit has no line.

The line stands in the header of the chat. With a header of your own, place `TaskLine` from the binding, or draw it from data with `createTaskLine(ui)`, also exported by `./results`.

#### Without a workspace

An app without a workspace imports the same function from `@keel-kit/workspace/results` and names the report itself. `reveal` brings the report on screen where it can be hidden. Register `workspaceCopy`, which this entry exports too, and `reportCopy` with the copy provider. The entry needs report-ui and chat-ui with their peers, and loads no shell, list or editor.

```tsx
import { useResults } from "@keel-kit/workspace/results"

function Row({ output, ResultRow }: RowProps): ReactNode {
  const report = reports.openReport(host, output.documentId)
  return useResults(output, { report, readOnly, reveal: showReport }).map((row) => (
    <ResultRow key={row.id} {...row} />
  ))
}
```

#### From an edit to its row

A tool that edits the report runs on your host. It applies the change, asks `changeOutput` what came of it, and writes that into the log of the conversation. The chat makes a row of it. [chat-ui](../chat-ui/README.md#from-a-tool-of-yours-to-a-row-in-the-answer) shows this way from a tool to its row as a whole file that runs. For a report, these are the pieces:

| Piece | For a report |
| --- | --- |
| The event type | `defineEventTypes({ prefix: "document.", version: 1, types: { "document.output": DocumentOutputSchema } })` |
| What the tool writes | `changeOutput(state, changeSetId)` after `apply` or `propose`. Give the change set the `origin` with the `turnId` and the `promptId` that the tool got. |
| The fold | The prefix `document.`, a `key` for each row, a `fold` that returns the event’s body, and `turnId` from `DocumentOutputSchema` |
| The renderer | None is needed in a workspace. Elsewhere put a function under `document.` in `products`. It reads `data` with `DocumentOutputSchema` and draws `Row` from [Without a workspace](#without-a-workspace), as the one in the example with the swipe does. |

The [server of the example](../../tools/workspace-example/src/server-sessions.ts) has such a tool, and its [client](../../tools/workspace-example/src/client.ts) the fold.

### While something loads or fails

The frame stands from the start. A pane that is still loading says so after a short wait. If the list cannot be loaded, the report pane says what failed and offers Retry, which also says that it is trying. A list that is already there stays when a refresh fails. The list loads again as soon as a revision is saved or a suggestion is made or decided in the open report.

### Compose a different view

Call the binding’s `useWorkspaceController` once. It supplies the current route, authorized index, open task, report and conversation props, source requests and navigation actions. The default composition uses the same hook. The report surface owns the writer and loads the shared reading position. Keep it mounted when hiding it. Preserve both slots to retain selection, scroll and pending writes.

```tsx
const { useWorkspaceController, Report, Conversation, Layers, Rail, shell } = createWorkspace(options)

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

Give each area a bounded height and place it with your layout system. `Report` shows its own line with title, state and menu. Pass `header={false}` where a header of yours holds `ReportStatus`. Pass a function as `children` to arrange the text yourself, as [report-ui](../report-ui/README.md#place-the-parts-yourself) describes. The list of changes and the comments can then stand in panes of their own. The other parts draw no title line of their own. `controller.titles` names the report and the chat, and `controller.hasChat` tells whether a conversation belongs to what is open. Pass `titled` to `Rail` where the place around it already names the list. To keep the divider and the phone form, use `shell.AppShell`, or spread `shell.usePanel()` on `ui.ShellFrame`. `Layers` presents the task drawer, the options, the name form and the notice when a new task or a command fails. A custom switcher calls `controller.switchPane("report")` or `controller.switchPane("chat")`. Pass `{ replace: true }` where both panes are on screen, so that Back skips the step. Use `controller.show({ kind: "tasks" })` when navigation is offscreen. The [second arrangement](../../tools/workspace-example/src/desk-app.tsx) of the example has three columns, or one at a time on a phone. It gives changes and comments their own panes and supplies a different theme, copy packs and a URL codec.

Right-click a task, document or output link, press Shift+F10 or use its visible menu. The menu exposes available operations. **Show in chat** goes to the message that a saved revision came from, also in another task, and marks it. A saved version in the list or the chat can also be compared with the draft. A saved version has the same commands here as in the report. [Report UI](../report-ui/README.md#list-saved-versions-elsewhere) owns them. The renderer’s `menuPolicy` can customize the `task`, `document` and `output` surfaces, or preserve browser context handling. A standalone library accepts a registry row kind as the second argument to `createLibrary` for icon and detail rows.

## Seams

The host supplies authorized `TaskIndex`, `DocumentStore`, `ResumeStore` and `OriginResolver` adapters, an optional `UnsavedStore` for text that could not be stored, a `chat(sessionKey, documentId)` binding to the session’s stable `ChatStore`, whose messages name the open document, and a document update subscription. Its optional `createTask` returns the new task with a document, its optional `threads` tells what goes on in the conversations, its optional `dispatch` stops one or lets it go on, and its optional `about` knows the limit of a task and what it asks before. The optional `Options` component receives the current document ID and a close action. Access flags control presentation. Enforce every permission again on the host.

Supply `link(route)` to `createWorkspace` to enable copy-link actions. Optional `host.rename(target, id, title)` updates the task or the reader’s library label. This leaves saved and approved copies intact. With `host.nameLimit` the name form takes no more characters than that and says so.

Keep the standard ask fold when supplying chat products. Use `DocumentOutputSchema` from `@keel-kit/documents/tasks` to validate the product row. It carries `type: "document.output"`, `documentId`, `revisionId`, the one-based `revisionNumber`, `title` and `kind` of `saved`, `proposed` or `edited`. The kind `result` has no number. Take it from `changeOutput` for a change. It then has the `turnId` of the turn that made it. Return that from the `turnId` of your `ProductFold`, so that a late result still stands with its answer. Saved output opens its exact revision. Proposals and edits open the draft at what changed. A source lookup checks the document and revision against the session key, turn ID and prompt item ID. When no task on the list holds that session, a dialog shows the words of the prompt. The workspace drops them on dismissal or loss of history access.

## Testing

From the repository root, run `pnpm exec vitest run packages/workspace/test` for route isolation and for what a result says after later changes. The [report binding](../report-ui) covers competing drafts and interrupted writes. Start the local authoring host with `pnpm --filter @keel-kit/workspace-example dev`. Append `?surface=library`, `?surface=chat`, `?surface=editor`, `?surface=preview` or `?surface=comparison` to open an individual surface.

## Lessons

Bind one report UI per principal. All routes to a document share its writer, including a failed checkpoint awaiting retry. The report binding holds managed reloads and requests a browser prompt while writes are outstanding. Reading positions remain distinct across tasks and versions. Two tasks with the same report are one text on screen, so a switch between them keeps its scroll position, caret and typing. Each task keeps its own chat position.

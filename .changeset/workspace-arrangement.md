---
"@keel-kit/workspace": minor
---

Arrange the workspace your way. `layout` chooses the main pane, the side of the other one, the task list and the width of each pane. `headers` fills or replaces the line above a pane. For an arrangement of your own, `useWorkspaceController` gives the state and `Rail`, `Report`, `Conversation` and `Layers` are separate parts.

What the assistant did is a row in its answer. An edit has Show, Undo and Redo, and suggestions have Show. `useResults` gives the same as data for a row of your own, and `@keel-kit/workspace/results` does so for an app without a workspace.

New task starts at once: `createTask` gets a first title, and the message box takes the focus. A saved document says that its version is approved, and it is the one selected row while it is open. Show in chat goes to the message that a version or a change came from.

The list says which conversation waits, works or has news once the host gives it `threads`. A list or a document that cannot be loaded is named, with Retry.

To adapt an existing binding:

- Pass `reports`, the result of `createReportUi`, in place of `PersistedReport`.
- Call `shell.useProviderProps()`. The binding returns its `shell` in place of `useProviderProps`.
- Import `canRestoreFocus` from `@keel-kit/app-shell/web`.
- Use `app` and `target` of `workspaceRoutes()` in place of `workspaceApp` and `workspaceRoute`.
- Register `reportCopy` beside `workspaceCopy`, also for a library alone.

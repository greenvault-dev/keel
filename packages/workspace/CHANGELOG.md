# @keel-kit/workspace

## 0.1.0

### Minor Changes

- 1b31b90: A task that another conversation started can be followed, stopped and continued from where it was started.
  
  - The task list says what each task does in the words of chat-state. `LibraryProps.states` replaces `activity`, `TaskState` replaces `TaskActivity`, and `taskState` makes one from a conversation. The words `waiting`, `working` and `news` left `workspaceCopy`.
  - With `dispatch` on the host, the menu of a task has Stop and Continue, also for a task that is not open. The button that opens the list has a mark while such a task needs input.
  - A `task.started` record is a row in the chat, from `useStartedTask`: the state with Open, Stop and Continue, then the changed places and the suggestions that wait, with Show, and Undo for all of the edits. `outcome` in `TaskAbout` adds what else came of it, such as “sent to Mira”. A `document.output` of the kind `result` is a link to the report as the task left it.
  - `TaskLine` stands under the name of a started task and opens its steps, what it can change and read, what it asks before and how much of its limit is used. `about` on the host supplies what only the app knows, with the action at the limit. `createTaskLine` draws it without a workspace.
  - A switch between two tasks with the same report keeps the scroll position, the caret and the typing.
  - `WorkspaceHost` takes the optional `unsaved` of `ReportHost`.
  - `WorkspaceController` gains `thread`, `about`, `calls` and `openTask`.
  
  A copy pack for the namespace `workspace` needs the new words `about`, `stepDone`, `stepNow`, `canChange`, `canRead`, `asksBefore`, `limit` and `used`.
- 92c6e73: Resume task conversations and structured reports, follow saved revisions to their source requests and decide on proposed changes individually. Undo and Redo cover typing, accepted suggestions and edits of the assistant in one history. Embed the editor, isolated preview or comparison independently. The web report editor uses optional ProseMirror peers.
- 5f98b55: Arrange the workspace your way. `layout` chooses the main pane, the side of the other one, the task list and the width of each pane. `headers` fills or replaces the line above a pane. For an arrangement of your own, `useWorkspaceController` gives the state and `Rail`, `Report`, `Conversation` and `Layers` are separate parts.
  
  What the assistant did is a row in its answer. An edit has Show, Undo and Redo, and suggestions have Show. `useResults` gives the same as data for a row of your own, and `@keel-kit/workspace/results` does so for an app without a workspace.
  
  New task starts at once: `createTask` gets a first title, and the message box takes the focus. A saved document says that its version is approved, and it is the one selected row while it is open. Show in chat goes to the message that a version or a change came from.
  
  The list says which conversation waits, works or has news once the host gives it `threads`. A list or a document that cannot be loaded is named, with Retry.
  
  To adapt an existing binding:
  
  - Pass `reports`, the result of `createReportUi`, in place of `PersistedReport`.
  - Call `shell.useProviderProps()`. The binding returns its `shell` in place of `useProviderProps`.
  - Import `canRestoreFocus` from `@keel-kit/app-shell/web`.
  - Use `app` and `target` of `workspaceRoutes()` in place of `workspaceApp` and `workspaceRoute`.
  - Register `reportCopy` beside `workspaceCopy`, also for a library alone.
- 92c6e73: Preserve unrelated edits when handling competing changes and keep individual decisions reversible through later typing. Share browser reload protection through installable and expose the document library independently.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [65e10cf]
- Updated dependencies [65e10cf]
- Updated dependencies [65e10cf]
- Updated dependencies [3995de5]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [5f98b55]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [1b31b90]
- Updated dependencies [1b31b90]
- Updated dependencies [1b31b90]
- Updated dependencies [2183668]
- Updated dependencies [5f98b55]
- Updated dependencies [782384e]
- Updated dependencies [943a6d7]
- Updated dependencies [aeb9c9a]
- Updated dependencies [cda4090]
- Updated dependencies [359bc80]
- Updated dependencies [68a0f80]
- Updated dependencies [0c6ce8e]
- Updated dependencies [943a6d7]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [7bdc613]
- Updated dependencies [5f98b55]
- Updated dependencies [92c6e73]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [7567f84]
- Updated dependencies [ba134af]
- Updated dependencies [92c6e73]
- Updated dependencies [92c6e73]
  - @keel-kit/app-shell@0.1.0
  - @keel-kit/chat-state@0.1.0
  - @keel-kit/installable@0.1.0
  - @keel-kit/documents@0.1.0
  - @keel-kit/report-ui@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/chat-ui@0.1.0
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/copy@0.1.0
  - @keel-kit/device@0.1.0

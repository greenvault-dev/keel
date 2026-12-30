---
"@keel-kit/workspace": minor
---

A task that another conversation started can be followed, stopped and continued from where it was started.

- The task list says what each task does in the words of chat-state. `LibraryProps.states` replaces `activity`, `TaskState` replaces `TaskActivity`, and `taskState` makes one from a conversation. The words `waiting`, `working` and `news` left `workspaceCopy`.
- With `dispatch` on the host, the menu of a task has Stop and Continue, also for a task that is not open. The button that opens the list has a mark while such a task needs input.
- A `task.started` record is a row in the chat, from `useStartedTask`: the state with Open, Stop and Continue, then the changed places and the suggestions that wait, with Show, and Undo for all of the edits. `outcome` in `TaskAbout` adds what else came of it, such as “sent to Mira”. A `document.output` of the kind `result` is a link to the report as the task left it.
- `TaskLine` stands under the name of a started task and opens its steps, what it can change and read, what it asks before and how much of its limit is used. `about` on the host supplies what only the app knows, with the action at the limit. `createTaskLine` draws it without a workspace.
- A switch between two tasks with the same report keeps the scroll position, the caret and the typing.
- `WorkspaceHost` takes the optional `unsaved` of `ReportHost`.
- `WorkspaceController` gains `thread`, `about`, `calls` and `openTask`.

A copy pack for the namespace `workspace` needs the new words `about`, `stepDone`, `stepNow`, `canChange`, `canRead`, `asksBefore`, `limit` and `used`.

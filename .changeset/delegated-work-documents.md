---
"@keel-kit/documents": minor
---

Describe work that one conversation hands to another, and keep what came of it.

- A `Task` can say which message started it (`startedBy`) and what it may read and never changes (`reads`). `documentIds` stay what it may change. Stored tasks load as before.
- `TaskStartedSchema` describes the `task.started` record in the conversation that started a task.
- `save` with `result` keeps the report as a task left it. This revision has the reason `result`, no number, and stands beside the saved ones: `head`, `savedRevisions` and `revisionNumber` do not count it. No second copy is stored where a revision holds the same report. `resultRevision` finds the one to open, `resultOutput` gives the record for the conversation, and `isResult` tells such a revision apart.
- `DocumentOutput` has the kind `result`, which has neither `revisionNumber` nor `changeId`. Check `kind` before you read these two. `saved` and `proposed` are now two members of the type, so `Extract<DocumentOutput, { kind: "saved" }>` finds one.
- `apply` takes `since`, the draft as it was when the work began. What the author wrote, deleted or took back after that is never replaced, even if the assistant has read it. The change waits as a suggestion.
- `UnsavedStore` and `UnsavedDraftSchema` in `/resume` keep text that could not be stored across a reload.
- `callIds` derives the IDs of a change and its operation from a tool call, and `applyOnce` answers a repeated call with success and no second edit. `changeOutput` still tells what an edit did after the author has undone it.

# @keel-kit/documents

## 0.1.0

### Minor Changes

- 3995de5: Preview a version for its audience, exclude hidden slides and private notes, and download editable documents and workbooks. A trusted host can fit static artwork before offline PDF printing.
- 1b31b90: Describe work that one conversation hands to another, and keep what came of it.
  
  - A `Task` can say which message started it (`startedBy`) and what it may read and never changes (`reads`). `documentIds` stay what it may change. Stored tasks load as before.
  - `TaskStartedSchema` describes the `task.started` record in the conversation that started a task.
  - `save` with `result` keeps the report as a task left it. This revision has the reason `result`, no number, and stands beside the saved ones: `head`, `savedRevisions` and `revisionNumber` do not count it. No second copy is stored where a revision holds the same report. `resultRevision` finds the one to open, `resultOutput` gives the record for the conversation, and `isResult` tells such a revision apart.
  - `DocumentOutput` has the kind `result`, which has neither `revisionNumber` nor `changeId`. Check `kind` before you read these two. `saved` and `proposed` are now two members of the type, so `Extract<DocumentOutput, { kind: "saved" }>` finds one.
  - `apply` takes `since`, the draft as it was when the work began. What the author wrote, deleted or took back after that is never replaced, even if the assistant has read it. The change waits as a suggestion.
  - `UnsavedStore` and `UnsavedDraftSchema` in `/resume` keep text that could not be stored across a reload.
  - `callIds` derives the IDs of a change and its operation from a tool call, and `applyOnce` answers a repeated call with success and no second edit. `changeOutput` still tells what an edit did after the author has undone it.
- 5f98b55: Let an assistant edit a report directly. The `apply` operation changes the draft where the text is still as it was read, and leaves the rest as a suggestion. `changeOutput` describes the result for a conversation. `suggestOnly` makes a report take suggestions only.
  
  - `undo` takes one change or several in one step, `redo` brings them back, and both refuse when the words were changed since. A suggestion waits for a decision again after it, also one that was rejected.
  - A suggestion is accepted only while the words it was written for still stand. `retarget` writes it for the present text, and `accept` with `retarget: true` applies it in the same step. `projectChange` previews both.
  - `restsOn` names the blocks and cells that a change was worked out from, such as the figures behind a total. `accept` and `redo` refuse once one of them reads otherwise, and `proposeEdit` takes the list too. A table counts without the cells that this change or an earlier one with `restsOn` wrote and did not name by their own ID, such as the total.
  - `conflicts` lists the changes with a place that nobody looked at since the numbers behind it changed. A place stays followed when somebody types over it, moves its sentence elsewhere, or deletes it and writes one or several in the same spot. A listed sentence stays listed until somebody confirms it or another change with `restsOn` writes it. Another number typed into a cell answers for that cell. It is a reminder and not a check, and a place that no change ever wrote brings none. `claimValues` gives these places as they read now, and `claimPlaces` adds where they stand. `confirm` says that they fit, so the draft can be approved. With `readings` it says so of single places.
  - Comments can be corrected, resolved and deleted, and keep their place through more edits. One on a whole cell stays with the cell. `mapComment` tells where a comment stands after an edit.
  - A revision says when and why it was saved, and names the origin of the change that it saved last. Restoring it reopens the suggestions that were open then and brings its comments back.
  - `savedRevisions` lists the versions for a person. The blank text of a new report is not one of them, so the first save is number 1 in `revisionNumber` too.
  
  A host that sends `save`, `approve` or `restore` itself passes the time as `at`. It asks `needsRecovery(state)` whether a restore has to keep the draft first, in place of `documentStatus(state).dirty`.
- 359bc80: Start a standalone presentation and revise selected slides in chat. For linked work, inspect saved sources and changed calculations, then choose which draft values, words, notes and charts to refresh.
- 0c6ce8e: Create an editable presentation tied to a saved report revision. The browser entry offers an outline, slide editor, suggestion review and rehearsal with a separate audience view. Speaker notes stay with the author when a slide is revised or restored.
- 7bdc613: Review changed figures one place at a time. Split sentences stay together, copies have their own answers and an empty total stays listed. `claimPlaces` includes all ranges and numeric source IDs. Handle the new `reopen` command for Undo and send automatic confirmations with `by: "assistant"`. Tasks using `since` leave later author confirmations intact.
  
  The report notice and approval list show the figures to check. Hosts can use `onLeave` to check edited paragraphs and `isCorrecting` to defer a notice during a correction. Chat shows live facts in full before a decision.
- 92c6e73: Resume task conversations and structured reports, follow saved revisions to their source requests and decide on proposed changes individually. Undo and Redo cover typing, accepted suggestions and edits of the assistant in one history. Embed the editor, isolated preview or comparison independently. The web report editor uses optional ProseMirror peers.
- ba134af: Edit a single-sheet workbook, inspect formulas and compare chart scales. Cell and range changes share report revisions, proposals and selective undo. The optional browser entry exposes a grid, formula bar and chart that can be placed independently.
- 92c6e73: Keep undo data, pending targets and comment anchors with each saved revision. Require a new target for displaced insertions, keep comment anchors consistent across input methods and explain how to resolve inconsistent claims before approval.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 92c6e73: Preserve unrelated edits when handling competing changes and keep individual decisions reversible through later typing. Share browser reload protection through installable and expose the document library independently.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0

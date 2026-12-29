---
"@keel-kit/documents": minor
---

Let an assistant edit a report directly. The `apply` operation changes the draft where the text is still as it was read, and leaves the rest as a suggestion. `changeOutput` describes the result for a conversation. `suggestOnly` makes a report take suggestions only.

- `undo` takes one change or several in one step, `redo` brings them back, and both refuse when the words were changed since. A suggestion waits for a decision again after it, also one that was rejected.
- A suggestion is accepted only while the words it was written for still stand. `retarget` writes it for the present text, and `accept` with `retarget: true` applies it in the same step. `projectChange` previews both.
- `restsOn` names the blocks and cells that a change was worked out from, such as the figures behind a total. `accept` and `redo` refuse once one of them reads otherwise, and `proposeEdit` takes the list too. A table counts without the cells that this change or an earlier one with `restsOn` wrote and did not name by their own ID, such as the total.
- `conflicts` lists the changes with a place that nobody looked at since the numbers behind it changed. A place stays followed when somebody types over it, moves its sentence elsewhere, or deletes it and writes one or several in the same spot. A listed sentence stays listed until somebody confirms it or another change with `restsOn` writes it. Another number typed into a cell answers for that cell. It is a reminder and not a check, and a place that no change ever wrote brings none. `claimValues` gives these places as they read now, and `claimPlaces` adds where they stand. `confirm` says that they fit, so the draft can be approved. With `readings` it says so of single places.
- Comments can be corrected, resolved and deleted, and keep their place through more edits. One on a whole cell stays with the cell. `mapComment` tells where a comment stands after an edit.
- A revision says when and why it was saved, and names the origin of the change that it saved last. Restoring it reopens the suggestions that were open then and brings its comments back.
- `savedRevisions` lists the versions for a person. The blank text of a new report is not one of them, so the first save is number 1 in `revisionNumber` too.

A host that sends `save`, `approve` or `restore` itself passes the time as `at`. It asks `needsRecovery(state)` whether a restore has to keep the draft first, in place of `documentStatus(state).dirty`.

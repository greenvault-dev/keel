---
"@keel-kit/report-ui": minor
---

A report is a set of parts that share one document: `ReportText`, `ReportStatus`, `ChangeList`, `CommentList`, `HistoryList`, `VersionComparison` and more. Use `PersistedReport` as it is, or place the parts yourself with `openReport` and `useReport`. Every action is also a function that answers with a sentence for the person when it cannot be done.

- **Undo and Redo** share one history for typing, decisions about suggestions and edits of an assistant. A suggestion waits again after Undo. A notice about what someone else changed has its own Undo.
- **Suggestions and comments** open beside their text, or in a sheet on a phone. A suggestion whose text changed since asks for a check before it is used. Comments can be corrected, resolved and deleted.
- **Notices** stand at the bottom edge of the pane, so the text keeps its place. Approving asks first and says what is still open. A sentence or a total that a change wrote brings a reminder once the numbers behind it are others. It stays after the author typed over a sentence, until the author says that it fits. It is not a check, and a place that no change ever wrote brings none. Over a saved version a notice says when the draft changed. A message leaves when it is not true any more.
- **Restoring** asks first and then shows the draft, also when `RestoreCard` stands in a place of your own.
- **Comparison** is one text with the old words struck out and the new ones marked. `sideBySide` puts the versions next to each other.
- **The editor** keeps the caret, the scroll position and unfinished typing when someone else changes the report. It takes pasted cells from a spreadsheet, selects a whole cell when a click or a tap comes back to the report, marks places through `marks`, and needs `@keel-kit/report-ui/editor.css`.
- **`@keel-kit/report-ui/commands`** has the name and the commands of a saved version for a list or a link elsewhere.

Use `PersistedReport` or the parts in place of `ReportPanel`, `resolveVersion` of documents in place of `visibleReport` and `versionExists`, and `createReadingCache` in place of `createReading`. `checkedView` is not exported any more, because `PersistedReport` checks a stored view itself. A copy pack for `report` needs a look, because many of its words are different.

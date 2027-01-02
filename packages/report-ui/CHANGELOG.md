# @keel-kit/report-ui

## 0.1.0

### Minor Changes

- 3995de5: Preview a version for its audience, exclude hidden slides and private notes, and download editable documents and workbooks. A trusted host can fit static artwork before offline PDF printing.
- 1b31b90: Show the result of a task in the history, open it with a way back to the draft, compare it and restore it. It has a name of its own, no number and no approval. `resultName` supplies the name of its task. `ReportScope.carry` lets a report go on where the same version stood in another place, and typing that met someone else's change stays until it is used or discarded, also when the text leaves the screen.
  
  `Draft.stored()` stores what was typed and still waits, and says whether that worked. After a lost connection the text is saved by itself once the host names the document again in `subscribe`, and the notice then speaks of the text and not only of the reading position.
  
  **Suggest my text** works on the report as it is when it is pressed, also when it changed again after the conflict. One press is enough, even if the report changes again before the suggestion is stored. Text that the host refuses stays in the report and can be tried again or discarded. With `unsaved` on `ReportHost`, or as the last argument of `createDraft`, such text also survives a reload.
- 359bc80: Start a standalone presentation and revise selected slides in chat. For linked work, inspect saved sources and changed calculations, then choose which draft values, words, notes and charts to refresh.
- 0c6ce8e: Create an editable presentation tied to a saved report revision. The browser entry offers an outline, slide editor, suggestion review and rehearsal with a separate audience view. Speaker notes stay with the author when a slide is revised or restored.
- 7bdc613: Review changed figures one place at a time. Split sentences stay together, copies have their own answers and an empty total stays listed. `claimPlaces` includes all ranges and numeric source IDs. Handle the new `reopen` command for Undo and send automatic confirmations with `by: "assistant"`. Tasks using `since` leave later author confirmations intact.
  
  The report notice and approval list show the figures to check. Hosts can use `onLeave` to check edited paragraphs and `isCorrecting` to defer a notice during a correction. Chat shows live facts in full before a decision.
- 5f98b55: A report is a set of parts that share one document: `ReportText`, `ReportStatus`, `ChangeList`, `CommentList`, `HistoryList`, `VersionComparison` and more. Use `PersistedReport` as it is, or place the parts yourself with `openReport` and `useReport`. Every action is also a function that answers with a sentence for the person when it cannot be done.
  
  - **Undo and Redo** share one history for typing, decisions about suggestions and edits of an assistant. A suggestion waits again after Undo. A notice about what someone else changed has its own Undo.
  - **Suggestions and comments** open beside their text, or in a sheet on a phone. A suggestion whose text changed since asks for a check before it is used. Comments can be corrected, resolved and deleted.
  - **Notices** stand at the bottom edge of the pane, so the text keeps its place. Approving asks first and says what is still open. A sentence or a total that a change wrote brings a reminder once the numbers behind it are others. It stays after the author typed over a sentence, until the author says that it fits. It is not a check, and a place that no change ever wrote brings none. Over a saved version a notice says when the draft changed. A message leaves when it is not true any more.
  - **Restoring** asks first and then shows the draft, also when `RestoreCard` stands in a place of your own.
  - **Comparison** is one text with the old words struck out and the new ones marked. `sideBySide` puts the versions next to each other.
  - **The editor** keeps the caret, the scroll position and unfinished typing when someone else changes the report. It takes pasted cells from a spreadsheet, selects a whole cell when a click or a tap comes back to the report, marks places through `marks`, and needs `@keel-kit/report-ui/editor.css`.
  - **`@keel-kit/report-ui/commands`** has the name and the commands of a saved version for a list or a link elsewhere.
  
  Use `PersistedReport` or the parts in place of `ReportPanel`, `resolveVersion` of documents in place of `visibleReport` and `versionExists`, and `createReadingCache` in place of `createReading`. `checkedView` is not exported any more, because `PersistedReport` checks a stored view itself. A copy pack for `report` needs a look, because many of its words are different.
- 92c6e73: Resume task conversations and structured reports, follow saved revisions to their source requests and decide on proposed changes individually. Undo and Redo cover typing, accepted suggestions and edits of the assistant in one history. Embed the editor, isolated preview or comparison independently. The web report editor uses optional ProseMirror peers.
- ba134af: Edit a single-sheet workbook, inspect formulas and compare chart scales. Cell and range changes share report revisions, proposals and selective undo. The optional browser entry exposes a grid, formula bar and chart that can be placed independently.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 92c6e73: Preserve unrelated edits when handling competing changes and keep individual decisions reversible through later typing. Share browser reload protection through installable and expose the document library independently.
- 92c6e73: Keep undo data, pending targets and comment anchors with each saved revision. Require a new target for displaced insertions, keep comment anchors consistent across input methods and explain how to resolve inconsistent claims before approval.
- Updated dependencies [3995de5]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [1b31b90]
- Updated dependencies [1b31b90]
- Updated dependencies [5f98b55]
- Updated dependencies [782384e]
- Updated dependencies [943a6d7]
- Updated dependencies [cda4090]
- Updated dependencies [359bc80]
- Updated dependencies [0c6ce8e]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [7bdc613]
- Updated dependencies [92c6e73]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [7567f84]
- Updated dependencies [ba134af]
- Updated dependencies [92c6e73]
- Updated dependencies [92c6e73]
  - @keel-kit/documents@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/copy@0.1.0

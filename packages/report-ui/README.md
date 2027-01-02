# @keel-kit/report-ui

## Purpose

Edit a structured report, compare versions and decide on individual changes. The package gives an app separate parts that share one document. Place them where you like, use only some of them, or draw your own from the same data and functions. `PersistedReport` is a simple arrangement of the parts. Nothing needs a conversation or a workspace. The host supplies the editor and the preview.

## Install

Choose exact versions within the declared peer ranges. Install the selected renderer and its peers separately.

```sh
pnpm add --save-exact "@keel-kit/report-ui@$REPORT_UI_VERSION" "@keel-kit/documents@$DOCUMENTS_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" react@19.3.1 zod@4.6.7
pnpm add -D --save-exact @types/react@19.3.3
```

For the optional web editor, add the following peers. A host that needs only the [isolated preview](../ui-web/README.md#api) can omit the editor and all of these peers.

```sh
pnpm add --save-exact prosemirror-history@1.5.3 prosemirror-model@1.25.13 prosemirror-state@1.4.4 prosemirror-transform@1.13.0 prosemirror-tables@1.8.5 prosemirror-view@1.44.4
```

## API

For browser leave warnings, install [installable and its peers](../installable/README.md#install). Bind the components once. Include `reportCopy` in the surrounding copy provider. Load the `./editor` entry only when opening the editor. Its optional `./editor.css` stylesheet reads the host theme tokens.

```tsx
import { systemIds } from "@keel-kit/base";
import { createReportUi, type PersistedReportProps } from "@keel-kit/report-ui";
import { guardReload } from "@keel-kit/installable/web";
import { createUi } from "@keel-kit/ui-web";
import { ReportEditor } from "@keel-kit/report-ui/editor";
import "@keel-kit/report-ui/editor.css";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";

const ui = createUi(SAMPLE_REGISTRY);
const { PersistedReport, Comparison } = createReportUi(ui, {
  ids: systemIds, Editor: ReportEditor, Preview: ReportPreview, hold: guardReload(window),
});

export function Report(props: PersistedReportProps) {
  return <PersistedReport {...props} />;
}
```

Mount `<PersistedReport host={host} documentId={id} />` with authorized `host.documents` and `host.resume` stores. Bind once per principal. Supply `host.subscribe(callback)` when anybody else can write to the document, such as an assistant, a second tab or your own code. Without it the report shows what it loaded and what it wrote itself, and hears of another change only when a write of its own is refused. Optionally pass an `onSource(origin, revisionId)` prop to go to the message that a change or a revision came from. No chat service is required. Supply `host.unsaved`, an [`UnsavedStore`](../documents/README.md), to keep text that could not be stored across a reload. Set `readOnly` when the principal cannot write and enforce permissions in the host.

The line above the text shows the state, the number of open comments, the number of suggestions that wait, and **Save revision** when the draft differs from the latest revision. The comments open their list and the suggestions open the next one. While a `CommentList` stands on the page, the line leaves the number of comments out, because the list shows them already. In a narrow pane the state is a second line under the title, and one number stands beside its icon. On a saved revision the action is **Open draft**. Typing there does nothing, and a short message says so once, with the way to the draft. Everything else is under Report actions, always in the same order. It begins with **History**, so a quick Enter changes nothing. A suggestion opens as a card beside its text, or in a sheet on a phone. Accept or reject it, and the next one opens. After the last one the card closes and the keyboard is in the text. The second press of a double click or a held key does not decide that one. When a decision could not be stored, its button becomes Retry. Escape or a click elsewhere closes a card, and the keyboard goes back to where it was opened. If that is the text, the caret stands where the selection ended, so the next key replaces nothing.

**Suggest edits** makes suggestions of what the author types, until they choose **Edit directly**. A notice stays in view as long as this is on. Opening, closing and deciding suggestions or comments does not end it.

When the text of a suggestion, or a figure it rests on, changed after it was written, its card says that it needs a check. The main button is then **Use anyway**, which writes the suggestion for the present text and applies it in one step.

A comment has the same form in a card and in the list. **Cancel** throws the words away. Closing the card any other way keeps them for the next time. A comment on all of a cell stays with the cell when its figure is deleted or another one is typed there.

The card of a change that is in the text already closes when the author types in its place. Tab goes from the text into the open card. In a table it goes to the next cell, and into the card from the last one.

Nothing that the report announces moves the text. A failed save, a place that was written for other numbers, a change by someone else and a lost reading position stand in a notice at the bottom edge of the pane, and the text keeps its place. After a failed save the line says **Not saved** and the notice has Retry. When somebody else changed the same words, the notice has **Compare**, which shows both texts as they are now. **Suggest my text** makes the author’s words a suggestion for the report as it is at that moment, also when it changes again meanwhile. If the host refuses the text, it stays in the report, with **Retry** and **Compare**. Only **Discard my changes** gives it up. A notice about the text has **Show**, which goes to the place. What someone else changed is also tinted for a moment, and its notice has **Undo**, which puts the earlier words back there as an edit of the author. Over a saved version a notice says **The draft changed** instead, with **Open draft**. Actions without a visible result, such as saving, approving, or deleting a comment, answer with a short message. Undo and Redo do too, with the opposite action on it, and they say when a comment lost its place. A message leaves early when it is not true any more. After a restore it names the revision that holds the earlier text. The renderer shows these messages through its `useNotices`, which `createUi` provides. Without one, the text says what Undo and Redo did.

Saving creates a revision and keeps the draft editable. The first save is Revision 1, because the empty text of a new report is not counted. History lists the draft and the revisions, newest first, each with its time, whether it is approved, and whether it was kept before going back to another one. Each has the same commands there and in the line above the text: open, compare with the draft, restore, show in chat, copy a link and approve. Supply `revisionLink(documentId, revisionId, approvedId?)` to enable copying an authorized link.

The report as a task left it is a [result](../documents/README.md) and stands in History under that name, without a number. Supply `resultName(origin)` with the name of the task whose turn that was, and it says **Result of** that task. A result opens like a saved revision, with a line over the text that says **As the task left it**, and **Open draft** leads back. It can be compared and restored. It cannot be approved: restore it, and approve the draft.

Approving asks first. The question says that the version is kept exactly as it is, that it has a link of its own if you supply `revisionLink`, which approved revision it takes the place of, and how many comments and suggestions are still open. It also says that an approval cannot be withdrawn, only replaced by approving a newer revision. From the draft, it saves a revision first if one is needed. Afterwards the approved version is on screen, which nobody can type in. **Open draft** leads back to the text.

Before it restores a revision, the report shows what will change in the text and says what is kept. What only the draft holds is saved as a revision first. Suggestions that were open in the restored revision are open again with their wording, and comments return to the places they had there. The report also counts later suggestions and comments that lose their place.

When the inputs to a sentence or total change, a notice quotes one place at a time and names the current figures to compare it with. The report follows what a change [rests on](../documents/README.md#what-a-change-rests-on). The host supplies any calculations. **Show** marks the place, including both halves of a split sentence. **It fits** confirms just that place. Choose **Undo** to take the answer back, or **Next** to review another. The approval dialog keeps answered rows in place and waits for every answer. A saved revision retains its open questions, so the author can answer them in the draft and approve that instead.

A sentence added independently has no reminder. Another number typed into a cell settles that cell. Clearing a total leaves it open. Changing the inputs asks again. A pending suggestion stands in for its reminder. Pass `isCorrecting(ranges)` to `PersistedReport` to defer a draft notice while a task is correcting those words. Approval still checks every place. The optional `onLeave(draft, id)` adapter lets a host check edited text when the author leaves a paragraph or cell.

Comparison shows one text. What the earlier version had is struck out and grey. Behind it stands what the later one has, bold on a tint, word by word. A sentence that was mostly rewritten is marked as a whole. Only changed blocks and table rows are shown, each table with its headings, until the reader asks for the whole report. Columns of numbers stand at the end of their cells in the editor and in every read-only view.

Right-click, the menu button, Shift+F10 or the menu key open the same commands. In the text the button stands behind the line of the selected words, and is gone when nothing is selected. With a finger it stands at the line of the caret, and a long press or a double tap leaves the words to the phone. The web provider’s `menuPolicy` can adjust them by surface: `report`, `revision`, `comment` and `selection`. `report` is the menu of `ReportStatus`. The selection menu puts Undo and Redo first, then comments and suggestions, the clipboard, the row of a table, and bold and italic. A comment belongs to words in one paragraph or cell. Otherwise the entry is off and says so. Shift + right-click opens the browser menu. To mount `ReportEditor` directly, pass `Menu={ui.Menu}` and the optional action handlers from `ReportEditorProps`. The parts supply these bindings automatically.

### Place the parts yourself

`createReportUi` returns the parts and `openReport(host, documentId)`. Every call with the same store and document gives the same report, so parts in different panes show the same thing and open the same suggestion.

```tsx
import { type ReportHost, type ReportUi, useReport } from "@keel-kit/report-ui";

export function Review({ ui, host }: { ui: ReportUi; host: ReportHost }) {
  const report = ui.openReport(host, "shift-report");
  const { changes } = useReport(report);
  const last = changes.find((c) => c.status === "accepted");
  return <>
    <ui.ReportText report={report} cards={false} />
    <ui.ChangeList report={report} />
    {last && <button type="button" onClick={() => void report.show(last.id)}>Show the last change</button>}
  </>;
}
```

| Part | What it shows |
| --- | --- |
| `ReportText` | The text with everything that waits in it marked. `cards={false}` leaves the open suggestion or comment to a `ChangeList` and a `CommentList` that you put on the page. Add comment is offered only while a card or a list can take the comment. With two texts of one report, the card stands beside the one that was used. `view` and `onView` control the version and the mode. `placeholder` sets other words for an empty report. |
| `ChangeCard` | One change with what was there, what comes instead, and Accept and Reject, or Undo once it is applied. |
| `ChangeList` | The suggestions that wait, and under them the earlier changes. The open one is spelled out and closes with its button or Escape. After a decision the next one takes its place, and the last one stays with its Undo. An earlier one says what became of it: accepted, edited by the assistant, rejected, undone, or that its text changed later. |
| `CommentList` | Every comment with Edit, Resolve and Delete, and a way to its text. They stand in reading order, behind those that are not in the text any more. Resolved ones are folded at the end. A new comment is written here too: after Add comment the form stands at the top with the focus, so a page with `cards={false}` needs no form of its own. |
| `ReportStatus` | State, comments, suggestions, main action and menu in one line, for the header of a pane. Where the renderer’s `useNarrow` says that the bar around it has two lines, it shows one number beside its icon: of the suggestions, or else of the comments. The menu has the rest. For a report that takes suggestions only, the state says so. |
| `HistoryList` | The draft, every saved version and the results of tasks, newest first, each with its time and its commands. The one on screen is marked. |
| `VersionComparison` | What changed between two versions, with a choice of both. `from` and `to` set where it starts, and null is the draft. Without them it starts with the latest revision that differs from the draft. |
| `RestoreCard` | The question before restoring `revisionId`: what that changes and what it keeps, with Cancel and Restore. It takes the focus when it appears. After Restore the report shows the draft, wherever the card stands. `onDone(restored)` tells the answer, so that you can take the card away. It has no heading, so give the place around it one. |
| `ReportLayers` | Whatever `openLayer` opened. The comments and the changes stand beside the text where there is room, and the text stays editable. Otherwise they are a sheet, like the rest. `shows` limits it to some kinds. |
| `ReportProblem` | What could not be loaded or saved, with Retry, and the choice when two writers changed the same place. It shows nothing while all is well. `onRetry` says where the keyboard goes when the notice leaves. `PersistedReport` has it already. |
| `Comparison` | What changed between two reports that you pass as `before` and `after`. |

`VersionComparison` and `Comparison` take `sideBySide` to put the versions next to each other. Where they do not fit, one stands under the other.

Pass `onSource(origin, revisionId)` to a part to link a change to its request, and `readOnly` to take the buttons away. `ReportStatus`, `HistoryList` and `ReportLayers` also need `view` and `onView`, because they open other versions. They, `VersionComparison` and `RestoreCard` take `resultName` too.

A `view` says which version is on screen and where the reader is in it. It is a `ReportView`, a plain value that your app keeps. A part that wants to show something else calls `onView` with the next one. `usePlace` and `PersistedReport` keep it for you.

| Field | Meaning |
| --- | --- |
| `revisionId` | The saved revision on screen. A view without it shows the draft. |
| `approvedId` | The approved copy of that revision, if it was opened as one |
| `pane` | `"report"`, or `"preview"` for the preview |
| `mode` | `"editing"`, or `"reviewing"` while typing makes suggestions |
| `selection`, `focus`, `reportScroll` | Where the reader was. Leave them out when you open another version. |

So a button of your own shows the draft with `onView({ pane: "report", mode: view.mode })`.

The lists have no space around them, so their words start where the container does. Give them the 16 px of the pane title with `<ui.Inset space={3} inline={4}>`.

The menu of `ReportStatus` opens the lists, the comparison and the questions about restoring and approving through `openLayer`. A list that already stands on the page has no entry there. Put one `ReportLayers` on the page to show them. To show some of them in a place of your own, name the others in `shows` and read `layer` for yours. A `ReportLayers` never closes a layer that it does not show.

```tsx
import { type OpenReport, type ReportUi, useReport } from "@keel-kit/report-ui";

export function Below({ ui, report }: { ui: ReportUi; report: OpenReport }) {
  // Beside this part: <ui.ReportLayers {...place} shows={["history", "changes", "comments", "approve"]} />
  const { layer } = useReport(report);
  if (layer?.kind === "compare")
    return <ui.VersionComparison report={report} from={layer.from} to={layer.to} sideBySide />;
  if (layer?.kind === "restore")
    return <section>
      <h2>Restore a revision</h2>
      <ui.RestoreCard report={report} revisionId={layer.revisionId} onDone={() => report.openLayer(null)} />
    </section>;
  return null;
}
```

An app adjusts the menu of `ReportStatus` through the `menuPolicy` of the web provider, by these IDs:

| Version | IDs in their order |
| --- | --- |
| Draft | `history`, `compare-versions`, `save`, `comments`, `changes`, `mode`, `preview`, `copy-link`, `approve`, `undo`, `redo` |
| Saved version | `history`, and the [commands of a saved version](#list-saved-versions-elsewhere) with `preview` ahead of `copy-link` |

`mode` switches between editing and suggesting. `save` and `comments` are there while the line has no button for them, and `preview` while the report is shown. `copy-link` needs `revisionLink`. A reader gets only what a reader can do.

A pane that has a header already can hold the state itself. Turn off the line of `PersistedReport` with `header={false}`. `usePlace` takes the same props and gives the parts beside it the version that is on screen. It gives nothing until the report is loaded.

```tsx
import type { PersistedReportProps, ReportUi } from "@keel-kit/report-ui";

export function Pane({ ui, ...props }: PersistedReportProps & { ui: ReportUi }) {
  const place = ui.usePlace(props);
  return <>
    <header>{place && <ui.ReportStatus {...place} />}</header>
    <ui.PersistedReport {...props} header={false} />
  </>;
}
```

To keep loading, a missing version, the reading position and the notice about a failed save, but arrange the rest yourself, pass a function as `children`. It gets the same props that `usePlace` gives.

```tsx
import type { PersistedReportProps, ReportUi } from "@keel-kit/report-ui";

export function PlainText({ ui, ...props }: PersistedReportProps & { ui: ReportUi }) {
  return <ui.PersistedReport {...props}>
    {(place) => <>
      <ui.ReportText {...place} cards={false} />
      <ui.ReportLayers {...place} />
    </>}
  </ui.PersistedReport>;
}
```

The functions work without a part on screen. Decisions that are called at the same time are stored one after the other. Each one that can fail answers `{ ok: true }` or `{ ok: false, reason }`, where `reason` is a sentence for the person.

| Function | What it does |
| --- | --- |
| `open(id?)`, `close()` | Open a change or a comment beside the text. Without an ID it is the next suggestion. |
| `show(what)` | Scroll to the text of changes, of a comment or of the `news`, and tint it for a moment. Pass text ranges to tint exactly these. If the changes are all suggestions that wait, the first one opens instead. |
| `highlight(ids)` | Keep the places of changes marked, for example while something is hovered. Suggestions that wait are marked in the same way, and their card stays closed. `null` ends it, and so does a decision or an undo. |
| `accept(id)`, `reject(id)` | Decide a suggestion. If its text or its figures changed since, `accept` writes it for the text as it reads now and applies that, so ask the person first. A comment whose text goes away stays without a place. Pass `mappings` to `accept` to give it one. |
| `confirm(ids, readings?)` | The person has read the statements of these changes, and they fit the numbers behind them. With the `readings` of `claimPlaces` this is said of these places only. |
| `undo(ids?)` | Without an ID, take back the latest step (see [Undo and Redo](#undo-and-redo)). With IDs, take back one change or rejection, several in one step, or a whole change set by its ID. If one of them cannot be undone, none is, and the reason names it. |
| `redo(ids?)` | Bring back what Undo took last, or the undone changes with these IDs. It is refused once their text was changed, or the figures they rest on. `redoBlocked(state, ids)` gives that reason ahead of time. |
| `renew(id)` | Write a suggestion for the text as it reads now without applying it, or open a decided one again. |
| `note(range)`, `writeNote(text)`, `addNote()` | Start a comment on some text, write it and add it. The text stays until it is stored. |
| `attach(commentId, range)` | Put a comment on other text. |
| `editComment(id, text)`, `resolveComment(id, resolved?)`, `deleteComment(id)` | Correct, finish or remove a comment. `resolveComment(id, false)` opens it again. The answer of `deleteComment` has `undo`, for a message with that button. |
| `dismissNews()` | The person has seen what someone else changed. |
| `save()` | Create a revision. |
| `restore(revisionId)` | Put a revision into the draft. What only the draft holds is saved as a revision first. |
| `approve(revisionId)` | Keep a frozen copy of a revision. `null` is the draft, which is saved as a revision first if it needs one. It does not ask. For the question, open the layer `approve`. |
| `openLayer(layer)` | Open `changes`, `comments`, `history`, `compare`, `restore` or `approve`. `null` closes it. |

`useReport(report)` follows the report from your own component. `subscribe` and `get` do the same without React. A `ReportChange` holds a title, a `status` and the edits in whole words, in the order of the text. Each edit has a readable place, and a `range` while its words stand there. The status is `open`, `accepted`, `edited` for a direct edit of an assistant, `rejected` or `undone`. `present` is false once the words of an accepted change or an edit are gone. `outdated` means that the text or its figures changed since the suggestion was written, and `edits` already show what `accept` would write. `blocked` is a sentence that says why it cannot be decided as it is, and `needs` has the IDs of the changes it names. `comments` lists what would lose its place with the next step, and `detached` what lost it already.

The answer of a tool names a change set. Its changes in `useReport` have that ID as `setId`. `show`, `highlight`, `undo` and `redo` take the ID of the set for all of them:

```tsx
import { type OpenReport, useReport } from "@keel-kit/report-ui";

export function EditRow({ report, changeSet }: { report: OpenReport; changeSet: string }) {
  const changes = useReport(report).changes.filter((c) => c.setId === changeSet);
  return <p>
    {changes.length} {changes.length === 1 ? "change" : "changes"}
    <button type="button" onClick={() => void report.show(changeSet)}>Show</button>
    <button type="button" onClick={() => void report.undo(changeSet)}>Undo</button>
  </p>;
}
```

A successful answer can carry `detached`, the comments that lost their place to the action, and `said`, a sentence about what Undo or Redo did, for a message. Its `undo` takes back what the sentence is about, also after something else was done. `news`, a `ReportNews`, holds what someone else changed: the `places` they wrote, the comments that lost their place and have none yet, an `id` for `show`, and `undo`, which writes the earlier words back. `undo` is missing when there are no earlier words to write back. The news stays until `dismissNews`, or until its places are gone. An assistant’s edit and a decision are not news, because they are listed with the changes.

### Edit and rehearse a presentation

Load `@keel-kit/report-ui/presentation.css` and register `presentationCopy`, `slideArtCopy` and `rehearsalCopy` alongside `reportCopy`. The three additional namespaces and browser controls come from `@keel-kit/report-ui/presentation`. Bind `PresentationDocument` and `PresentationComparison` to the `Presentation` and `PresentationComparison` adapters. Hosts can supply `CreatePresentation` to create a new document from the supplied document and saved revision IDs. Use `approvalOf` and `versionLabel` for the label of the source revision.

A standalone deck opens in the slide viewer. Pass `onSelection` to follow the selected slide in a chat. For decks created from a saved revision, pass `renderSource` for an inline report, `onSourceReport` to open that revision. An optional synchronous `suggest` receives the audience projection and a style. Review can apply its title and body only. Asynchronous assistants can use ordinary document proposals. A slide restore keeps current speaker notes. Restoring a whole document revision includes the notes from that revision.

For a custom arrangement use `SlideOutline`, `SlideEditor`, `SpeakerNotes`, `SlideReview`, `SlideArt` and `Rehearsal`. Keep the `ui.content.slide-art` CSS layer intact and readable by the browser from the same origin or via CORS. Rehearsal opens a separate window containing the current artwork and its styles. Share that window alone. The author window contains the timer, next slide and notes. If pop-ups or styles are blocked, rehearsal stays available locally.

### Preview a download

Register `exportCopy` alongside the workbook and presentation copy, load their styles and supply the optional `Export` adapter to add **Export** to the actions menu.

```tsx
import "@keel-kit/report-ui/export.css";
import { ExportSheet, exportCopy } from "@keel-kit/report-ui/export";

const reports = createReportUi(ui, {
  ...adapters,
  Export(props) {
    return <ExportSheet {...props} ui={ui} prepare={prepare} renderFile={renderFile} />;
  },
});
```

Return a `planExport` result from `prepare(state, view)`. The sheet previews the audience content, lists exclusions and flags format limits. Bind `renderFile(plan, format)` to the reviewed version and return its bytes. Recheck access and draft generation on the host. For PDF, reuse `ExportDocument` or render the visible slides with `SlideArt`, `@keel-kit/report-ui/slide-art.css` and `fitSlideArtwork` from the presentation entry. Hiding a slide also skips it in rehearsal and the audience window.

### Offer a source review

Load `@keel-kit/report-ui/trace.css` and register `traceCopy` from `@keel-kit/report-ui/trace`. Pass `TracePanel` a permitted `trace`, `busy`, `readOnly` and handlers for `onOpen`, `onInsert` and `onRefresh`. A null revision opens the draft. Offer `onUndo` when the host can reverse the last refresh. Check permissions and revalidate the selected IDs on the server.

For a custom layout, use `TraceInsert`, `TraceSources`, `TraceCalculations` and `TraceReview` separately. Hosts can supply `TextActions` above a text report and a `selectionAction` in the workbook cell menu. Omit these controls for unrelated documents.

### Edit a workbook

For the optional browser controls import `@keel-kit/report-ui/workbook.css` and include `workbookCopy` alongside `reportCopy` in the copy provider. Import `WorkbookDocument` and `WorkbookComparison` from `@keel-kit/report-ui/workbook` and pass `Workbook: WorkbookDocument` and `WorkbookComparison` to `createReportUi`. The [workspace example](../../tools/workspace-example/src/bindings.tsx) also forwards the selected range to the host. The sheet uses the same draft, revision comparison, change decisions and undo history as a report.

To arrange the controls yourself, call `useWorkbook` with a workbook report, a controlled `selection`, `onSelect`, `readOnly` and `onCommit`. Give the resulting `controller` to `WorkbookGrid`, `FormulaBar` and `WorkbookChart`. Placing the grid inside the formula bar puts the calculation below the grid. The commit handler receives a map of addresses to input strings for [workbookEdit](../documents/README.md#calculate-a-workbook). Pass a second report as `previous` to compare chart values and use `WorkbookReview` to separate written inputs from recalculated cells. Charts share a scale until the viewer selects **Fit each**.

### Undo and Redo

A report has one history in each window. A step is a run of typing, a suggestion that the author accepted or rejected, or an edit of the assistant, which counts as one step however many places it changed. Confirming a statement adds a step. Saving, comments, automatic checks and what another person wrote add none. After Undo a suggestion waits for a decision again, and Redo decides it as before. Undo takes the latest step back, brings the place into view and puts the caret there. Redo brings back what Undo took, until something new happens. A step whose text was changed since cannot be taken back. The answer says so, and the next Undo goes on with the step before it.

The keys, the menu of the text and `undo()` and `redo()` without an ID use this history. `useReport(report)` has `canUndo` and `canRedo` for buttons of your own. A change that is undone by its ID, in the list of changes or in a chat, leaves the history too. What another person wrote is taken back with **Undo** on its notice, and that is a step of its own. The history starts empty after a reload and after a revision was restored.

```tsx
import { type OpenReport, type ReportAnswer, useReport } from "@keel-kit/report-ui";

export function UndoButton({ report, tell }: { report: OpenReport; tell(answer: ReportAnswer): void }) {
  const { canUndo } = useReport(report);
  return <button type="button" disabled={!canUndo} onClick={() => void report.undo().then(tell)}>Undo</button>;
}
```

### List saved versions elsewhere

A library row or a link in a chat shows a saved version without the report. `@keel-kit/report-ui/commands` gives it the same names, words and order that the report uses. The entry loads no parts and no editor. It also exports `reportCopy`, which the copy provider needs.

```ts
import { versionCommands, versionName } from "@keel-kit/report-ui/commands";

const label = versionName(3); // Revision 3
const items = versionCommands({
  open: () => openReport("shift-report", "third"),
  compare: () => compare("shift-report", "third"),
  link: "/reports/shift-report?revision=third",
});
```

`versionCommands` returns items for a Menu. Give it a function for everything that this place can do, and leave out the rest. The IDs are `open`, `open-draft`, `compare`, `restore`, `source`, `copy-link` and `approve`, in this order. `source` goes to the message that the version came from. The commands have no icons, so give none to the ones you add in the same group. `versionName(n, "approved")` and `versionName(n, "superseded")` name a frozen copy.

### Edit a report

The keys work the same after a mouse click.

| Do this | Result |
| --- | --- |
| Click a cell, or reach it with Tab or the arrow keys | The cell is selected. The next key replaces its text. |
| Double-click a cell | The word or number under the pointer is selected. A triple click selects the text of the cell. |
| Press Enter or start typing | The cell is being edited. A click places the caret. Once the focus was elsewhere, the first click selects the cell again. |
| Escape, Enter or Tab while editing | The cell, or the next one, is selected. |
| Drag, or Shift with the arrow keys | Several cells are selected. Delete, Cut and typing clear them. |
| Down or Right in the last row of a table that ends the report, or a click below it | A new paragraph under the table. Up and Left do the same above a table that starts the report. It goes away again if it stays empty. |
| Ctrl or Command with A in a cell | The cell is selected, and with a second press the whole report. |
| Enter in a paragraph | The paragraph splits. |
| Ctrl or Command with B or I | Emphasis |
| Ctrl or Command with Z, and Shift to redo | Takes back the latest step. A comment gets its range back with its text. The keys also work on the buttons of the pane and of the card beside the text. A field keeps its own Undo. |

Copied cells are a grid that a spreadsheet understands. A pasted grid fills the cells from the selected one and never adds rows or columns. The editor says when values were left out. Each cell takes one line, so paragraphs and line breaks inside it become spaces. A merged cell puts its value in the first of the cells it covered.

An edit from elsewhere changes only the text that differs. The caret, selection, scroll position, undo history and an unfinished composition stay, also when the block or row that holds the caret moves. Typing also continues while a save or a decision is stored, and is applied after it. Only two edits to the same place open the comparison.

While the author writes a suggestion, the text shows what it changes: the old words struck out, the new ones in the colour of a suggestion. Comments and other suggestions stay marked. A suggestion that only adds words shows them in that colour at any time. One that replaces words has a dotted line under them until it is opened. Whoever comes back to the text from another view finds the caret where the selection ended, so the first key replaces nothing. In an empty report a click anywhere on the page places the caret.

To use `ReportEditor` without the parts, pass `history` with `undo` and `redo`, or null for the one that has nothing to do. Each may answer with a sentence, which the editor shows. Without `history` the editor takes back only the typing it saw itself. That leaves the blocks and rows that someone else added where they are. Words that someone else wrote inside a passage the author had just typed go away with that passage, and redo brings both back.

`ReportEditor` is controlled. Pass every `value` and `anchors` from `onChange` back at once, as `createDraft` does.

### Marks

Pass `marks` to point at places in the text. The document does not change.

```tsx
import { useRef } from "react";
import {
  ReportEditor, type ReportEditorHandle, type ReportEditorProps, type ReportMark,
} from "@keel-kit/report-ui/editor";

export function MarkedReport({ open, ...props }: ReportEditorProps & { open(id: string): void }) {
  const editor = useRef<ReportEditorHandle>(null);
  const marks: ReportMark[] = [
    { id: "edit-7", kind: "fresh", range: { id: "lead", from: 0, to: 4 } },
    { id: "note", kind: "comment", range: { id: "lead", from: 9, to: 18 }, onPress: () => open("note") },
  ];
  return <>
    <ReportEditor {...props} ref={editor} marks={marks} />
    <button type="button" onClick={() => editor.current?.reveal(marks[1]!.range)}>Show the note</button>
  </>;
}
```

| Kind | Use | Look |
| --- | --- | --- |
| `fresh` | Text that just changed | Tint that fades once per `id`. Several places start and fade together. |
| `place` | A place that somebody asked to see | The same in the colour of a comment, because nothing changed there |
| `change` | Text with a suggested change | Dotted underline, also where an empty range takes new words. With `replacement` the text is struck out and the new words stand behind it. With `block` they stand in a paragraph or heading of their own. With `replaced` the text is new, and the words it took the place of are struck out ahead of it. |
| `comment` | Text with a comment | Underline |
| `highlight` | Text to point out | The tint of `fresh` for as long as it is listed |

A mark follows its text until you pass a new range for its `id`. It goes away with its text and comes back when the author undoes that. With `whole` it covers all of the paragraph or table that holds its `range`. With `onPress` any kind opens by click, and by keyboard from one tab stop after the report. In the parts, a tinted place opens the card of its change with the old and the new words. A `label` replaces the words for the kind that a screen reader hears. `ReportEditorHandle.reveal(range)` scrolls a range into view, `select(range)` puts the caret there if the text has the focus, and `markRect(id)` returns the place of a mark on screen. To anchor a card, pass `beside={{ marks, ref }}` with the IDs of its marks. The editor keeps an invisible box over the first one and those close to it, and gives it to `ref`. The card then covers none of the words that change. It gives `null` while the text is hidden and on a phone, where a sheet fits better. Everything works in a read-only editor too.

Give `Comparison` two reports that the person may see. `resolveVersion` of documents finds a saved version, an approved copy or the draft. Validate version access before rendering. `sections(report, filter)` projects plain text and filtered rows for the isolated preview, and names the columns of numbers.

## Seams

Capture an origin with its revision and require a permitted lookup. The [workspace](../workspace/README.md) supplies a `ReportScope` to `PersistedReport` so the conversation and report share a reading position. The report defaults to the main landmark. Pass `landmark="region"` when embedding it inside an existing main landmark or alongside another main surface.

For a custom surface, `createDraft(id, store, ids, hold, unsaved)` handles ordered checkpoints and retries. It takes typing at any time. `stored()` stores what still waits, also after a failure, and resolves to false if that did not work. Wait for it before something outside the report uses the draft. After a lost connection, `load()` sends what waits, so have `subscribe` of the host name each open document once the connection is back. While `deciding` is set, `command` refuses other commands. `createReadingCache()` returns the reading position of a store and key, one for every binding that shares it, and saves its changes in order. Supply `guardReload(window, holds)` as the web hold callback to combine an optional managed reload hold with the browser warning. A browser can suppress the prompt. With `unsaved`, text that could not be stored returns after a reload and is sent again. Without it only acknowledged writes survive a forced close. A store answers `conflict` for every command that was written for an older generation, before it checks anything else.

## Testing

Run `pnpm exec vitest run packages/report-ui/test` for projection, interrupted saves, conflict comparison, view recovery and mode persistence. The [local example](../../tools/workspace-example/README.md) also mounts individual surfaces.

## Lessons

Keep the operation ID stable across a lost acknowledgement. Continued typing updates a trailing checkpoint while a write is pending or paused. When another writer was first, waiting typing moves on top of the newer draft if it touches other places. Otherwise a conflict keeps the local text visible alongside the stored draft. Saving local text as a suggestion keeps unrelated incoming edits and leaves the other writer’s draft and pending suggestion intact.

Announce a thing once. A suggestion that is marked in the text and counted above it needs no banner as well. Put a notice where it covers nothing that is being read, and never above the text. Keep the text in view while the author decides about it. Never carry out a decision on words that changed since, or on a change that took the place of another one under the pointer. Say that they changed, show the result for the present text, and leave the choice to the person without a button that stands out. Keep explicit decisions separate from saving. Say what a restore keeps by reading it from the result, so the words never promise more than the document does. An approved copy remains frozen. Later approvals mark earlier copies as superseded and keep them accessible in History.

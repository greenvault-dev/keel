# @keel-kit/documents

## Purpose

Store a structured report independently of its editor, presentation and conversation. An author has a working draft with immutable saved revisions. A separate approval pins one revision and its content. Multiple tasks can reference the same document. A host may also open a document directly.

## Install

Set each variable to the exact version of its package and check the declared peer ranges.

```sh
pnpm add --save-exact "@keel-kit/documents@$DOCUMENTS_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "zod@$ZOD_VERSION"
```

## API

```ts
import { createDocument, newOperation, type DocumentStore } from "@keel-kit/documents"

const initial = createDocument({
  id: "output", title: "Output", author: "author", revisionId: "first",
  report: { blocks: [{ id: "summary", kind: "paragraph", text: "", marks: [] }] },
})

async function save(store: DocumentStore) {
  const draft = await store.load(initial.id)
  if (!draft.ok) return draft
  const operation = newOperation(draft.value, { kind: "save", revisionId: "second" })
  return store.apply(operation)
}
```

Seed a store with the initial state. Use `DocumentStateSchema`, `ReportSchema` and `DocumentOperationSchema` to validate serialized inputs. Each write carries an operation ID, document ID, expected saved head and draft generation. Keep the same operation on retry. When a write conflicts, preserve local work and compare with a fresh read.

- `edit` checkpoints the draft. `save` creates a new revision without accepting suggestions. Its `origins` hold the origin of the change that it saved last, or nothing when only the author wrote. `approve` pins a saved revision free of known contradictions. An approved copy freezes the report, revision reference and rendition inputs (HTML format, version and title), excluding discussions and pending changes. `restore` starts a draft from a revision. Compare against the entire working draft first. When `needsRecovery(state)` is true, pass both `replaceDraft: true` and an unused `recoveryRevisionId`. The operation saves the displaced draft under that ID before restoring, so the author can recover it from history. This can be necessary although the text is unchanged, because comments and decisions are part of the draft too. `save`, `approve` and `restore` take the time as `at`, in milliseconds since 1970. The package never reads a clock. A revision then carries `at`, and `reason` says why it exists: `{ kind: "saved" }`, or `{ kind: "kept", before }` with the revision that was about to be restored. The [result of a task](#keep-the-result-of-a-task) has a reason of its own. An approved copy has `at` too. Both are optional.
- The first revision of a new report holds what `createDocument` was given. When that is blank, nobody saved it, so it is no version for a person. `savedRevisions(state)` lists the revisions without it, and `revisionNumber(state, id)` counts the same way: the first save is number 1. An approved revision is always listed. The result of a task never is, and `revisionNumber` throws for it, so ask `isResult(revision)` first where one can come up. Use these two for every list and name of versions, and `state.revisions` for the stored ones.
- `comment` adds a comment and `reattach` puts it on other text. `edit-comment`, `resolve-comment` and `delete-comment` correct, finish and remove it. A resolved comment keeps its place and does not count as open. To take a deletion back, add the same comment again. `documentStatus(state).comments` counts the open ones. `detachedComments(state, groupIds)` names the open comments that lost their place to a change and have none since.
- `apply` edits the draft on the author's behalf, for example for an assistant. It takes the same change set as `propose`. See [Edit on the author's behalf](#edit-on-the-authors-behalf).
- `propose` records a captured base, generation, targets and optional prompt origin. `suggest` updates a single pending author suggestion. `editingSuggestion` retrieves it after reload. The author’s mode lives in `ReportView` separately from pending changes.
- `projectChange` previews a decision, and `accept`, `reject`, `retarget`, `undo`, `redo` and `confirm` make it. See [Decide a change](#decide-a-change).
- A group with `structure` adds or removes blocks. Its `edits` are read from the two shapes it names, so text that changes too belongs into `structure.after`.
- Every block, row and cell has a distinct stable ID within a report. An empty report starts with one empty paragraph. `isBlank(report)` is true while it has no heading, sentence or table. `leaves(report)` lists its paragraphs, headings and cells in reading order. Text ranges use ordered half-open UTF-16 offsets on grapheme boundaries within one text block or cell. Marks in a replacement are relative to the inserted text. Edge insertions stay outside a range and a caret follows inserted text. `mapRange` returns null for an ambiguous location. Supply editor mappings for split blocks. `mapComment(before, after, range)` compares two reports and tells where a comment stands now. It is the usual choice. One on all of a cell stays with the cell, whatever is written there. Any other one moves with the text around it. Where that is not clear, it goes to its quote if this stands exactly once in the same paragraph or cell, before and after. An editor that maps positions itself uses `mappedComment(range, { startDeleted, endDeleted })` instead, which gives null when the edit took away an end of the quote. Explicitly reattach an affected comment or preserve it with a null range before applying an ambiguous change.

### Decide a change

A command applies completely or is refused. Each one takes the ID of a change group. `undo` and `redo` also take a list, which is one step.

| Operation | What it does |
| --- | --- |
| `projectChange(state, ids, mappings?, retarget?)` | Previews an acceptance, or the undo of an accepted change: the report, the replaced ranges, the comments and the ones that lose their place. Show it, then send the command for the same generation. `retarget` previews `accept` with `retarget: true`. |
| `accept` | Puts a suggestion into the draft. It is refused once the words it was written for, or the texts it [rests on](#what-a-change-rests-on), read otherwise. |
| `accept` with `retarget: true` | Writes the suggestion for the text as it reads now and applies that, for a person who looked at it. It replaces whole words and whole cells, so it never mixes the author’s letters with the proposed ones. |
| `retarget` | Does the same without applying it, and opens a rejected or undone change again. One that adds or removes blocks needs these blocks unchanged. Pass `edits` to choose the places yourself. A change with an `origin` keeps its wording and formatting, so submit other words as a new change. |
| `reject` | Leaves the draft as it is. |
| `undo` | Puts the earlier words back and keeps edits elsewhere. It takes a rejection back too. A suggestion is `pending` again. An edit that `apply` made becomes `undone`, and so does a suggestion of the author while another one of theirs is open. Changes in a list that were undone before are skipped. |
| `redo` | Makes undone changes again. It is refused while other words stand in their place, or when a text they rest on changed since the undo. It does not ask for the changes in `dependsOn`. |
| `confirm` | Says that somebody has read the statements of these changes and they fit. `readings` limits it to single places. See `conflicts` below. |
| `reopen` | Withdraw an author confirmation for the same `groupIds` and `readings`. A stale answer refuses the whole operation. |

- Undo is refused once the words it would replace were changed, even by one digit or if the author typed the same words again. When a later change replaced them, undo that one first. An edit elsewhere in the same cell counts too. If the author takes such an edit back, `returns` on that `edit` makes the undo possible again.
- An undone or rejected change follows its words through later edits, however many. A comment that lost its place to a change gets it back with the undo.

### What a change rests on

A total follows from the figures above it, and a sentence from the total. Nothing in the text says so. Name the texts that a change was worked out from in `restsOn`:

```ts
const change = proposeEdit(state, id, "Gold made 150", after, ["units-table", "gold-units"])
```

- `restsOn` holds IDs of blocks and cells. A table stands for all of its cells, so an added or removed row counts. An empty cell does not.
- In a table that you name, a cell does not count once this change or an earlier one with `restsOn` wrote it, such as the total, because it follows from the rest. A cell that a change names by its own ID stays among the figures. Name each figure that somebody gave this way, such as `gold-units`. Otherwise it no longer counts, for later changes either.
- The engine records how these texts read for the change, as `basis`. That includes what the changes in `dependsOn` write, so changes that were proposed together can be accepted one by one. `projectChange` checks one that waits for another against the texts as they will read once that one is in. A proposal cannot bring its own `basis`.
- `accept` and `redo` compare them. After an undo, `redo` also takes the texts as they read then.

`conflicts(state)` lists the changes with a place that nobody looked at since the numbers behind it changed. It is a reminder and not a check: it cannot calculate and does not know what a sentence means.

- Each cell and each sentence counts by itself. A place that no change ever wrote brings no reminder, such as a sentence that the author added. Neither do the figures named in `restsOn`, names and headings.
- A sentence that was deleted leaves its spot behind, between the same neighbours, or where the text above and below meet when its line went too. The next new sentence there is the same place. One that stood in the report lately is not new. When several are gone at one spot, all of them are where the new text is, because nobody can tell which part stands for which.
- The words of a deleted sentence win over its spot. Wherever they stand again, there the place is, also when another sentence was written in its spot meanwhile. A complete copy of a tracked sentence is tracked separately, even while the original stands. So is a new sentence with the same numbers that was written beside it first.
- Not followed is a sentence that is written anew in other words and in another place, or beside the old one with another number before that one is deleted.
- The text of a place is everything that stands where its sentence stood. When somebody parts it, that is all of its sentences. When somebody deletes it and writes several there, it is all of these too, also the ones that are written there later, until somebody answers or the numbers behind it change. `claimPlaces` gives them as one place. A sentence that is added beside words that still stand is no part of it.
- When Enter divides a sentence, both parts stay together as one place. This follows an exact split where one paragraph keeps its ID. A simultaneous rewrite and split or a partial copy can lose that association.
- Only two things answer for a sentence that is listed: `confirm`, and a later change with `restsOn` that writes it. Typing never does, whatever is typed. A sentence that is not listed can be edited freely. It counts as written for the numbers behind it at that moment, and other numbers list it.
- A sentence counts if it had a number once, also after somebody took the number out. One that never had a number does not.
- A cell is one value, so another number in it answers for it. Clearing a tracked total leaves an open place. It stays listed as long as one of the numbers that it was listed with still stands in it, as in “440 (as of 14:00)”.
- A later change with a `restsOn` of its own takes over the places that it writes. Of a place with several sentences it takes over the ones that it writes, and the place is listed until all are taken over or confirmed. Once it is undone, they are judged as before. Undo, Redo and a restored revision bring a text back together with what was known about it then. The engine remembers `historyLimit` wordings of each place. One that it forgot is listed.
- For a change with `restsOn` only the numbers in these texts count. Other words around them, a new name for a row and `dependsOn` do not. `accept` and `redo` still compare the whole text.
- A change without `restsOn` counts when the change in its `dependsOn` was undone or edited.
- `confirm` settles the places of a change, or only those whose `readings` it gets, for the numbers that stand there now, also when Undo and Redo bring them back later. Other numbers ask again. Pass `by: "assistant"` for an automatic check. An author confirmation protects the place from changes made with an earlier `since` baseline. Those changes wait as suggestions. A new task can change it again. It is stored with the draft and its revisions, so a restored text has the reminders it was saved with.

`claimPlaces(state, groupIds)` gives these places in reading order, each once also when several changes wrote it or two of them share a sentence: its first `range`, all its `ranges`, its `text`, the optional numeric input IDs in `sources`, the `groupIds` to confirm, and the `readings` that an answer is about. Pass these to `confirm` to answer for this place alone. Pass a revision ID to read them there. `claimValues(state, groupIds)` gives the texts alone. Save a new revision for approval once the places are settled. `draftRevision(state)` is undefined while the draft needs one.

Use `reconcile(base, local, incoming)` to combine independent edits. If it reports overlap, present the result as a choice and let the author decide before writing.

Consecutive typing in one text block or cell is combined into a checkpoint. The last `historyLimit` checkpoints support recent range queries. `reportAt` cannot reconstruct a full intermediate report inside a typing run. For such a generation, `rebaseRange` can still map an unchanged target outside the typed block or cell. Pending targets and accepted inverses track subsequent edits independently of the checkpoint count. Overlap, ambiguity or a missing target requires a new decision. An insertion or inverse cannot follow an edit touching its empty target. The author can choose a fresh caret position for a pending insertion. A restore never maps offsets by comparing text. Each new revision, including a recovery revision, records every change with its wording, decision and coordinates, and every comment. Restoring gives them back, also a comment that was edited, resolved or deleted since. A comment that was deleted before the revision was saved stays deleted. A suggestion that was open in the revision is open again, even if it was accepted or rejected later, and the later decision stays in the recovery revision. A suggestion that had lost its target in the revision still needs one. For changes made after the revision, an accepted one becomes undone and a rejected one stays rejected. An open text suggestion keeps its place if its words stand in the revision too. Otherwise it waits for `retarget`. A later comment keeps its place where its words stand in the revision, also if a change had taken that place away since. Otherwise it stays without an anchor. Only one author suggestion can be open, so the restored one closes a later one. `needsRecovery` is false while a saved revision already brings back the same text, anchors and decisions, and straight after a restore. A revision with fewer details still loads. It cannot supply undo, wording or anchors that it did not record. Saved revisions and approved copies remain independent of this window.

A suggestion loses its target when the author types over the text. It stays pending and comes back as soon as that text does, so a slip and its correction change nothing. The words at the place must be back as often as before, and the text on one side of them must be unchanged. A cell must hold its earlier value again. Otherwise `retarget` writes it for the new text. When the author types the suggested result, `isApplied(state, group)` is true. The suggestion is then no longer open: `isOpen(state, group)` is false, `documentStatus(state).pending` leaves it out, and changes that depend on it can be accepted. `isIntact(state, group)` tells whether the words of an applied change still stand as it left them. A change that depends on it can be accepted only then. `isPresent(state, group)` asks less: its words are still there, whatever else was written around them.

A stored edit from 170 to 175 is one digit. `wholeWords(text, edit)` gives it as a person reads it. A change keeps this in `words`, because the text it was written for is not kept forever. `standingWords(state, group)` tells where the words of each edit stand now, and null where they are gone. `placeCount(state, group)` counts those places for a sentence such as “4 places undone”. `direct` marks a change that `apply` put into the draft without asking. It is gone once the author reopens the change.

### Edit on the author's behalf

```ts
import { changeOutput, newOperation, proposeEdit, type DocumentStore, type Origin, type Report } from "@keel-kit/documents"

async function edit(store: DocumentStore, id: string, write: (draft: Report) => Report, origin: Origin) {
  const read = await store.load("output")
  if (!read.ok) return read
  const change = { ...proposeEdit(read.value, id, "Shorten the summary", write(read.value.draft)), origin }
  // Writing took a while. Send the change against the draft as it is now.
  const now = await store.load("output")
  if (!now.ok) return now
  const result = await store.apply(newOperation(now.value, { kind: "apply", change }))
  return result.ok ? changeOutput(result.value, change.id) : result
}
```

- Give each independent topic its own change group. Each group either changes the draft at once or stays as an open suggestion. It stays open when the author altered its words or a text it [rests on](#what-a-change-rests-on) since the change was written, when it overlaps another group of the same change, or when a change it depends on stays open. The author's text is never replaced in these cases.
- An assistant may read the report several times while it works. Pass `since`, the `generation` and `report` of the draft when the work began. A group then also stays open where the author wrote, deleted or took something back after that moment, even if the assistant has read it. Words that an earlier change of the assistant wrote do not count as the author’s. Store the baseline with the job, so that it survives a stop or a crash.
- The base and generation of the change belong to the draft it was written against. The operation carries the present ones. Resend the same operation after a lost answer. A change set with a known ID is refused, so it cannot apply twice. For a tool, take the IDs [from its call](#apply-a-tool-call-once).
- A group that adds, removes or reshapes blocks carries the `structure` before and after. Blocks that the author added or removed elsewhere meanwhile stay as they are. The group stays open when both sides changed the same block or one of them moved blocks.
- An applied group is recorded as accepted with its origin and its inverse. Comments whose whole text was replaced stay without a place until undo, except those on a whole cell.
- `changeOutput(state, changeId)` describes the result for a conversation. Its `edited` kind lists the `applied` and the `suggested` groups with ID and title. Pass the IDs of `applied` to `undo` or `projectChange`. If nothing was applied, the kind is `proposed`. A change with an `origin` also gives its `turnId`, which keeps the result with its answer. Create it from the state that the operation returned. A later state gives it too: what `apply` put into the draft stays in `applied` after an undo. A suggestion that was accepted since is there as well.
- A report can take suggestions only. Set `suggestOnly` in `createDocument` or send `{ kind: "configure", suggestOnly: true }`. `apply` then works like `propose`. The setting belongs to the report, so no tool has to know it. It does not limit the author's own `edit`. Let only the author or the host send `configure`. With [report-ui](../report-ui/README.md) on the page, send it through the open report, which keeps the order with what is being typed: `reports.openReport(host, id).draft.command({ kind: "configure", suggestOnly: true })`.

### Apply a tool call once

A process can end after an edit landed and before anybody heard of it. Take the IDs of the change from the call that makes it, and the edit can be found again:

```ts
import {
  applyOnce, callIds, changeOutput, operationFor, type ChangeSet, type DocumentState, type DocumentStore,
} from "@keel-kit/documents"

async function run(store: DocumentStore, now: DocumentState, call: { sessionKey: string; callId: string }, write: (id: string) => ChangeSet) {
  const { changeId, operationId } = callIds(call.sessionKey, call.callId)
  const operation = operationFor(now, operationId, { kind: "apply", change: write(changeId) })
  const result = await applyOnce(store, operation)
  return result.ok ? changeOutput(result.value, changeId) : result
}
/** What the call did, or nothing if it never got that far. */
async function recover(store: DocumentStore, call: { sessionKey: string; callId: string }) {
  const now = await store.load("output")
  return now.ok ? changeOutput(now.value, callIds(call.sessionKey, call.callId).changeId) : undefined
}
```

- `callIds` is for the one change that a call makes in a document. A call that writes to several documents uses the same IDs in each of them. `callId` must stay the same for one call and differ from every other call of its conversation.
- The same operation again gives its recorded outcome, as for every write. An operation that was built anew carries another draft or generation, so the store refuses it under the known ID. `applyOnce` then looks whether the document has this change with the same `origin`. If so, it returns the present state as a success and changes nothing. Every other refusal stays one, and so does a lost permission.
- A failed operation reserves its ID too. To try again after a conflict, send a new operation ID with the same change ID.

### Keep the result of a task

When a task ends or is stopped after an edit, keep the report as it is then, so that its conversation can show it after the author has written on:

```ts
import { newOperation, resultOutput, type DocumentState, type DocumentStore, type Origin } from "@keel-kit/documents"

async function finish(store: DocumentStore, now: DocumentState, revisionId: string, origin: Origin, at: number) {
  const result = await store.apply(newOperation(now, { kind: "save", revisionId, at, result: origin }))
  return result.ok ? resultOutput(result.value, origin) : result
}
```

- `origin` is the turn that ended, in the conversation of the task, with the message that it answers. The revision gets the `reason` `{ kind: "result", origin }` and names the same request in `origins`, so its source leads to the task.
- It stands beside the saved revisions. The saved head, the numbers and `documentStatus` stay as they are, and the next change is based on the saved head as before. It can be compared and restored like any other. A draft that was restored from it counts as unsaved. To approve it, restore and save it first.
- No second copy is stored. If a revision holds the same text with the same places to look at, or this turn has its result already, `save` with `result` succeeds without a new revision. The `revisionId` you sent then names nothing. `resultRevision(state, origin)` gives the revision to open, and `resultOutput` the record for the conversation. Read both from the state that the operation returned, and store the record together with it.
- The package does not know whether the task edited anything. Ask `state.changes` for one with the `origin` of the task before you keep a result.

### Numbers in tables

`numericColumn(table, column)` tells whether a column holds numbers, so that every view can align it the same way. The first row is the heading and does not count. Signs, currencies, thousands separators, percent, a unit word and brackets are allowed. A number can start with its decimal mark. Empty cells and lone dashes are ignored.

### Make a presentation

Call `makePresentation({ slides })` with a nonempty array of slides. A deck can contain its own text and chart values. If an author starts from a report, also pass `source`, a `SlideSource` with the document ID, revision ID and report title. The host reads the saved revision and chooses the wording, notes and chart values. Store the result as its own report. Keep the source immutable on the server. Later edits to the source report do not change the slides.

Use `presentationOf(report)` to read a complete deck. A slide has a stable ID, title, body, notes, a layout (`split`, `flip` or `focus`), a compact text flag and a graphic. Optional graphic bounds are percentages of the slide. Use `adjustSlidePosition` for bounded moves and proportional resizing. The title, body and notes have separate addresses from `slideFieldId`, even after reordering. Submit a revised deck through ordinary document commands.

For audiences or a writing assistant, project the selected slide with `audienceSlide`. This copies only public fields, including chart points. Pass that projection across the boundary. The original report, its history and the source reference belong to the author.

### Prepare a file for someone else

Use `planExport(state, view, policy)` to resolve the draft, saved revision or approved copy. Give it a public title in the document state and identify author-only blocks in the host policy. The planner cannot infer confidentiality from prose. Mark a slide with `hidden: true` to keep it in the deck and out of the audience view. Keep at least one slide visible.

Install the optional peer `fflate` to write editable files. Import the writers only where files are made.

```ts
import { planExport } from "@keel-kit/documents";
import { writeDocx, writeXlsx } from "@keel-kit/documents/office";

const plan = planExport(state, view, { privateBlocks: ["author-note"] });
const { content } = plan;
if (!plan.officeIssue && !plan.invalidCells.length) {
  if (content.kind === "document") save(writeDocx(content.report));
  if (content.kind === "workbook") save(writeXlsx(content.book));
}
```

Pass only the projected content to a writer. Counts, slide numbers and warnings belong to the author. The writers return bytes and reject unsupported inputs. DOCX preserves headings, paragraphs, strong and emphasized text and tables. XLSX preserves a single sheet, supported formulas, percentages and a chart whose labels and values each occupy one row or column. The recipient can inspect every cell. The workbook note stays behind. The host can render the document or visible slides to PDF.

### Review a linked correction

Keep relationships in the host. Validate the choice of link or copy, saved workbook revision and addresses with `DocumentReferenceSchema`. A copy records its origin and keeps its values. A link can offer changes when the workbook changes. Pin the reference to the destination revision so earlier work keeps its original meaning.

Use `calculationChanges(before, after, cells, locale)` to compare inputs and dependent calculations. Build an authorized `DocumentTraceSchema` projection with source requests, calculations and affected draft places. If access fails, return `problem: "unavailable"` and empty arrays. Before writing, check access and generations again, recompute the places and call `acceptsRefresh(places, ids)`. Apply selected values from that computation in one edit. Keep ambiguous edits marked for manual review and approved revisions intact.

### Calculate a workbook

`makeWorkbook` creates a report with a single fixed grid and an optional note. The stable cell IDs are also their addresses. A workbook keeps the inputs, formats and chart source ranges in each revision. Ordinary report tables treat leading equals signs as text.

```ts
import { calculateWorkbook, makeWorkbook, workbookEdit } from "@keel-kit/documents";

const sheet = makeWorkbook(
  [["Day", "Units"], ["Mon", "10"], ["Tue", "14"], ["Total", "=SUM(B2:B3)"]],
  { formats: {}, chart: { title: "Units", labels: "A2:A3", values: "B2:B3" } },
  "Check the afternoon shift.",
);
const corrected = workbookEdit(sheet, { B2: "12" });
const total = corrected && calculateWorkbook(corrected)?.cells.get("B4")?.value; // 26
```

Pass a valid edited report through the same edit, suggestion or assistant command as any other report. A bad address rejects the whole edit. Use `workbookRange` for addresses in reading order. Formulas support arithmetic, parentheses, cell references and ranges in `SUM` and `AVERAGE`. Inspect the cell's `input`, `references`, `explanation`, `value` and `error` separately. Use `workbookNumbers` for display. A percent format leaves the numeric fraction intact. A failed calculation has a null value and an error. If the plotted inputs are unavailable, the chart is unavailable too.

## Seams

`DocumentStore` owns persistence. In one host transaction, check permissions, match the operation ID and payload against prior receipts, call `applyDocument` for a new operation, then persist its result and receipt. Preserve snapshots as immutable values. Keep a draft per author and document. The host chooses retention, access rules, execution and storage.

Use `applyWithReceipt` inside the authorized transaction. Scope the `DocumentReceipts` key space to one writer and document. Supply a stable operation ID, a fingerprint covering the entire payload and a callback that validates the base and returns the `applyDocument` result. Commit the returned state only for a new successful operation. Persist receipts on both success and failure. Each successful write advances the generation by one. Keep every write after initialization on this path. An exact retry returns the original outcome without executing the callback. A changed payload under the same ID fails. If permission is denied, pass the failure as the last argument to reserve a new operation ID and prevent any replay.

Receipts grow with every write. Set a retry horizon and a storage budget for each authorized writer. Prune expired operations outside that horizon only after moving retained outcomes to a consistent seed and preserving every delta they need. The host must also reject expired retries. The example retains all receipts and implements no expiry.

`DocumentReceiptSchema` validates the persisted seed, generation deltas and individual operation outcomes. Each delta refers to a generation with one fewer set bit in its distance from the seed. Recovering a result therefore reads at most one delta per bit of the generation counter. For compact transport, use `createDocumentDelta` on JSON values, validate with `DocumentDeltaSchema`, then use `readDocumentDelta` on the exact same base. Parse the reconstructed value with its own schema before use. A delta grants no permission to replace a stored document.

`TaskIndex` and `OriginResolver` are available through `/tasks`. The optional summary fields `revisionNumber`, `approved` and `pending` carry the number of the displayed head, whether it is an approved one, and the number of open suggestions, which `documentStatus` counts. When a host leaves one out, show nothing for it. Leaving out `revisionNumber` says that nothing was saved yet, so a list of saved documents leaves out such a document of a task. In a `Task`, `documentIds` are what it may change. `reads` are what it may read and never changes, each with an `id` and, where no library lists it, a `title` for the person: `[{ id: "plan" }, { id: "logs", title: "Team logs" }]`. The host enforces both. `startedBy` is the message in another conversation that started the task. A stored task without these two loads as before. `TaskStartedSchema` describes the `task.started` record that this other conversation keeps, so that a row there finds the task and its conversation. Use `DocumentOutputSchema` for conversation links to a revision, a proposed change, an edit or the result of a task. A `result` has no `revisionNumber`. Include the precise `changeId` and base revision for proposal source navigation. List each document once, even across multiple tasks. Resolve a request only for a permitted document and revision with an exact session, turn and item match. A missing or restricted source returns `unavailable`. Document access is independent. Use `resolveVersion(state, revisionId, approvedId?)` for an exact match. A null revision selects the draft. A missing version never falls back to the draft. Use `draftRevision` to display a saved request only while the draft matches its exact saved or restored source.

`ResumeStore` in `/resume` scopes selection, pane, focus, filter, scroll anchors and mode to the principal’s task or standalone entry, document and revision or draft. Use `resumeKey` for the storage key within that principal’s namespace. Revalidate each anchor against the visible content on return.

`UnsavedStore` in `/resume` keeps text that could not be stored, with the document it was written for. Give each window and principal a place of its own, such as the session storage of the browser, and validate what you read with `UnsavedDraftSchema`. `save` with null clears it.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run `describeDocumentStoreConformance`, `describeTaskIndexConformance`, `describeOriginResolverConformance` and `describeResumeStoreConformance` from `/testing` with a fresh adapter per case and a contract runner. A memory store tells nobody that something was written. An app that writes to it beside an open report passes `subscribe` to the report's host and calls it back after each write, or the report shows the old text until it is opened again or a write of its own is refused.

The matching in-memory adapters are available from `/testing/document-store`, `/testing/task-index`, `/testing/origin-resolver` and `/testing/resume-store`.

## Lessons

A saved head can stay unchanged while a draft advances. Check both the head and generation, and keep the original targets until the author makes a decision. A repeated word can match more than one location. Preserve the thread and let the author select a new anchor when mapping is uncertain.

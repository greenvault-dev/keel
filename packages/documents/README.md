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

- `edit` checkpoints the draft. `save` creates a new revision without accepting suggestions. `approve` pins a saved revision free of known contradictions. An approved copy freezes the report, revision reference and rendition inputs (HTML format, version and title), excluding discussions and pending changes. `restore` starts a draft from a revision. Compare against the entire working draft first. For a dirty draft, pass both `replaceDraft: true` and an unused `recoveryRevisionId`. The operation saves the displaced draft under that ID before restoring, so the author can recover it from history.
- `propose` records a captured base, generation, targets and optional prompt origin. `suggest` updates a single pending author suggestion. `editingSuggestion` retrieves it after reload. The author’s mode lives in `ReportView` separately from pending changes.
- `projectChange` computes the final report, replacement ranges, resulting comments and unresolved anchors for either acceptance or undo. Show that result before committing an operation against the same generation. `accept` applies a group atomically. `reject` leaves the draft unchanged. `retarget` supplies explicit targets against current content. A request-linked change must retain its proposed text and formatting. Submit revised wording separately. `undo` uses the recorded inverse and preserves disjoint edits. Any edit to another part of the same cell invalidates its inverse. `conflicts` reports known inconsistencies based on declared group dependencies. Use `claimValues` for the disputed text and the supporting values. Correct both sides in the draft or compare with a consistent revision before restoring it. Save a new revision for approval.
- Every block, row and cell has a distinct stable ID within a report. An empty report starts with one empty paragraph. Text ranges use ordered half-open UTF-16 offsets on grapheme boundaries within one text block or cell. Marks in a replacement are relative to the inserted text. Edge insertions stay outside a range and a caret follows inserted text. `mapRange` returns null for an ambiguous location. Supply editor mappings for split blocks. Use `mappedComment` to detach a thread if the edit consumes either edge of its quote. Explicitly reattach an affected comment or preserve it with a null range before applying an ambiguous change.

Use `reconcile(base, local, incoming)` to combine independent edits. If it reports overlap, present the result as a choice and let the author decide before writing.

Consecutive typing in one text block or cell is combined into a checkpoint. The last `historyLimit` checkpoints support recent range queries. `reportAt` cannot reconstruct a full intermediate report inside a typing run. For such a generation, `rebaseRange` can still map an unchanged target outside the typed block or cell. Pending targets and accepted inverses track subsequent edits independently of the checkpoint count. Overlap, ambiguity or a missing target requires a new decision. An insertion or inverse cannot follow an edit touching its empty target. The author can choose a fresh caret position for a pending insertion. Repeated text with ambiguous alignment across a restore requires a new target. Saved revisions and approved copies remain independent of this window.

## Seams

`DocumentStore` owns persistence. In one host transaction, check permissions, match the operation ID and payload against prior receipts, call `applyDocument` for a new operation, then persist its result and receipt. Preserve snapshots as immutable values. Keep a draft per author and document. The host chooses retention, access rules, execution and storage.

Use `applyWithReceipt` inside the authorized transaction. Scope the `DocumentReceipts` key space to one writer and document. Supply a stable operation ID, a fingerprint covering the entire payload and a callback that validates the base and returns the `applyDocument` result. Commit the returned state only for a new successful operation. Persist receipts on both success and failure. Each successful write advances the generation by one. Keep every write after initialization on this path. An exact retry returns the original outcome without executing the callback. A changed payload under the same ID fails. If permission is denied, pass the failure as the last argument to reserve a new operation ID and prevent any replay.

Receipts grow with every write. Set a retry horizon and a storage budget for each authorized writer. Prune expired operations outside that horizon only after moving retained outcomes to a consistent seed and preserving every delta they need. The host must also reject expired retries. The example retains all receipts and implements no expiry.

`DocumentReceiptSchema` validates the persisted seed, generation deltas and individual operation outcomes. Each delta refers to a generation with one fewer set bit in its distance from the seed. Recovering a result therefore reads at most one delta per bit of the generation counter. For compact transport, use `createDocumentDelta` on JSON values, validate with `DocumentDeltaSchema`, then use `readDocumentDelta` on the exact same base. Parse the reconstructed value with its own schema before use. A delta grants no permission to replace a stored document.

`TaskIndex` and `OriginResolver` are available through `/tasks`. Optional `revisionNumber` and `pending` summary fields carry the displayed head and pending decision count. Use `DocumentOutputSchema` for conversation links to a revision or a proposed change. Include the precise `changeId` and base revision for proposal source navigation. List each document once, even across multiple tasks. Resolve a request only for a permitted document and revision with an exact session, turn and item match. A missing or restricted source returns `unavailable`. Document access is independent. Use `resolveVersion(state, revisionId, approvedId?)` for an exact match. A null revision selects the draft. A missing version never falls back to the draft. Use `draftRevision` to display a saved request only while the draft matches its exact saved or restored source.

`ResumeStore` in `/resume` scopes selection, pane, focus, filter, scroll anchors and mode to the principal’s task or standalone entry, document and revision or draft. Use `resumeKey` for the storage key within that principal’s namespace. Revalidate each anchor against the visible content on return.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run `describeDocumentStoreConformance`, `describeTaskIndexConformance`, `describeOriginResolverConformance` and `describeResumeStoreConformance` from `/testing` with a fresh adapter per case and a contract runner. The matching in-memory adapters are available from `/testing/document-store`, `/testing/task-index`, `/testing/origin-resolver` and `/testing/resume-store`.

## Lessons

A saved head can stay unchanged while a draft advances. Check both the head and generation, and keep the original targets until the author makes a decision. A repeated word can match more than one location. Preserve the thread and let the author select a new anchor when mapping is uncertain.

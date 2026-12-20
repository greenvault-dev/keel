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

- `edit` checkpoints the draft. `save` creates a new revision without accepting suggestions. `approve` pins a saved revision free of known contradictions. An approved copy contains the report and revision reference, excluding discussions and pending changes. `restore` starts a draft from a revision and requires explicit replacement of newer work.
- `propose` records a captured base, generation, targets and optional prompt origin. `suggest` updates a single pending author suggestion. `editingSuggestion` retrieves it after reload. The author’s mode lives in `ReportView` separately from pending changes.
- `projectChange` computes the final report, replacement ranges, resulting comments and unresolved anchors for either acceptance or undo. Show that result before committing an operation against the same generation. `accept` applies a group atomically. `reject` leaves the draft unchanged. `retarget` supplies explicit replacements against current content. `undo` uses the recorded inverse and preserves disjoint edits. `conflicts` reports known inconsistencies based on declared group dependencies.
- Every block, row and cell has a distinct stable ID within a report. An empty report starts with one empty paragraph. Text ranges use ordered half-open UTF-16 offsets within one text block or cell. Marks in a replacement are relative to the inserted text. Edge insertions stay outside a range and a caret follows inserted text. `mapRange` returns null for an ambiguous location. Supply editor mappings for split blocks. Explicitly reattach an affected comment or preserve it with a null range before applying an ambiguous change.

## Seams

`DocumentStore` owns persistence. In one host transaction, check permissions, match the operation ID and payload against prior receipts, call `applyDocument` for a new operation, then persist its result and receipt. Preserve snapshots as immutable values. Keep a draft per author and document. The host chooses retention, access rules, execution and storage.

`TaskIndex` and `OriginResolver` are available through `/tasks`. List each document once, even across multiple tasks. Resolve a request only for a permitted document and revision with an exact session, turn and item match. A missing or restricted source returns `unavailable`. Document access is independent.

`ResumeStore` in `/resume` scopes selection, pane, focus, filter, scroll anchors and mode to the principal’s task or standalone entry, document and revision or draft. Revalidate each anchor against the visible content on return.

## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. Run `describeDocumentStoreConformance`, `describeTaskIndexConformance`, `describeOriginResolverConformance` and `describeResumeStoreConformance` from `/testing` with a fresh adapter per case and a contract runner. The matching in-memory adapters are available from `/testing/document-store`, `/testing/task-index`, `/testing/origin-resolver` and `/testing/resume-store`.

## Lessons

A saved head can stay unchanged while a draft advances. Check both the head and generation, and keep the original targets until the author makes a decision. A repeated word can match more than one location. Preserve the thread and let the author select a new anchor when mapping is uncertain.

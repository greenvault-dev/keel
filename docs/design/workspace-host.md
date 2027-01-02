# Use the editors in your own app

Start with the smallest surface the reader needs. A report, a workbook and a deck can each stand on their own. A task adds a conversation. A saved version can also open without a task.

| Want to build | Bind once per signed-in reader | Supply in the host |
| --- | --- | --- |
| A report field in an existing page | [Report UI](../../packages/report-ui/README.md) with the web editor and preview adapters | An authorized document store, a reading position store and the document ID |
| A sheet with formulas | The same binding with the workbook controls, copy and stylesheet | A workbook document and the host's write policy |
| A deck revised through chat | A slide viewer using the presentation entry and slide stylesheet | The selected slide, a route back to the conversation and the permitted edit tools |
| A document library beside optional chat | [Workspace](../../packages/workspace/README.md) with the report binding, shell and chat | The reader's index, navigation, conversation stores, document notifications and authorized request lookup |

## Check the installed set

Start in a clean application outside the toolkit. Use the [installed guide](../../packages/discovery/README.md) to find the packages and read their installation sections. For each direct dependency compare the version in the guide with the installed manifest and its peer ranges. For example, with the installed binaries on the path, run the following from the application directory.

```sh
keel --version
keel search "edit document"
keel describe report-ui --json
keel adoption report-ui --json
keel docs report-ui
keel-check --version
keel-check
```

Record direct dependencies in [the adoption file](../../packages/consumer-check/README.md). Pin exact versions, including optional peers for the entry points you use. For staged builds use the version of each package from the same receipt and a local registry. A path to a tarball will fail the consumer check. Run the package manager's strict peer check and keep its lockfile. A working import in the toolkit checkout can draw on dependencies that the application never installed.

Build the embedded editor separately with no workspace, app shell or chat packages installed. Import the editor from `@keel-kit/report-ui/editor`, its `editor.css`, and the preview from `@keel-kit/ui-web/preview`. Register the renderer and report copy namespaces. Pass `Editor`, `Preview`, IDs and the optional reload guard to `createReportUi`. Mount `PersistedReport` in a bounded area. Its children can place a heading, `ReportStatus`, `ReportText` and `ReportLayers` in the host page. Keep the preview isolated from the editor.

## Keep the app in control

1. Bind a principal on the server. Derive every document, revision, request and tool grant from that principal. A read-only view or a hidden button only changes the display. A reader who may see a rendition alone should receive the permitted projection. A full document state includes drafts, history, comments and potentially speaker notes.
2. Keep the [document model](../../packages/documents/README.md) as the single writer for author commands and tool edits. Validate commands on entry. Restrict assistant operations to the tool handler. Commit the new generation, operation receipt and any associated output together. A retried operation returns its first outcome without rolling back later work.
3. Scope reading positions to the reader and `resumeKey`. Scope unsaved text to the reader, window and document. Notify mounted reports of changes. Keep the writer mounted while switching panes, and retain an interrupted write until it succeeds or the author discards it.
4. For a file-first layout use `useWorkspaceController` and the authorized library. Place `Report`, `Conversation` and `Layers` yourself. Opening a task can restore its last version. Opening its draft explicitly should lead to the draft. Respect the active pane on narrow screens, including when a source action brings chat forward.
5. Keep one stable [chat store](../../packages/chat-state/README.md) per session. A revision's source is the exact session, turn and prompt item recorded with it. Validate all three together with the document and revision before returning words. Keep source actions out of an editor without a conversation. A standalone artifact needs no linked workbook.

## Check the boundary

Try a new author and a restricted reader with different grants. Check what each can open directly as well as what appears in the list. Interrupt a save, change documents, use the keyboard to return and confirm the actual saved text. Open an earlier request after a newer answer. Check an approved copy separately from the current draft. Repeat at a narrow width and verify the host's stored data.

These checks cover the selected web composition. They do not establish native input behavior, production authentication, concurrent live collaboration, or support for every optional adapter.

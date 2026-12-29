# Report workspace example

## Purpose

Work on two independent reports, inspect their source requests and try a correction against an editable draft.

## Install

Run the example from the repository root after installing the workspace dependencies with the pinned Node and pnpm versions.

```sh
pnpm --filter @keel-kit/workspace-example dev
```

Open the loopback URL printed by Vite. Use only fictional data. The local process grants the browser a single example author session. The assistant follows a script. It uses no credentials and calls nothing outside this computer.

## API

### Work with the reports

**Output audit** starts with a shift report that the assistant wrote and somebody approved, and a draft with an author note and a comment on the leading team. The report knows what the total and the sentences were worked out from, so the first figure you type into it brings a notice. **Capacity check** has its own conversation and report, that the assistant wrote too, with three suggestions that wait. **New task** opens a blank report and its chat at once. The task goes by the first words of its first message, and the report by its first line until it is saved. **Rename** sets a name of your own.

Ask the assistant in the chat, in English or German. It answers in the language of the request and knows only these few. Anything else, such as moving a sentence, gets an answer that lists them and changes nothing. A question never changes the report. Beside a request it gets its answer in the same reply, and one sentence says when a part of the message was left out. The empty message box suggests a request that does something in the open report.

| Say | What happens |
| --- | --- |
| Blue made 165, not 150. | It reads the report, takes about three seconds and changes this figure, the total and the sentences that state them. The row in the answer has Show and Undo, and Redo after that. It also says when a comment lost its place. One message can name several teams. |
| Correct the report. | It brings the total and the sentences it can calculate in line with the table as it stands, with what you typed into it. It changes no row. When everything fits, it says so. Any other sentence that names a team or a figure stays, and the answer quotes it and asks you to check it. |
| Suggest Gold 160. Suggest the changes. | The report stays as it is. The changes wait as suggestions, and Show opens the first one. Without a figure it suggests what Correct the report would change. The answer quotes the sentences that it cannot judge here too. |
| Add a source note: … Add a note: … | It adds a paragraph with your words. Without any it asks for them. |
| Send the report to Mira. | “The shift lead” means Mira and “the customer” means Noor. Anybody else needs an address. The app marked this step to ask first, so Auto asks, with the recipient and the address, the report and the version. A draft with unsaved changes is saved as a revision and that one goes out. When the total or a sentence does not fit the table, it says so first and asks whether to correct the report or to send it as it is. Nothing is really sent. |
| Which revision did Mira get? | It answers from what it sent in this chat. |
| Who led the shift? Does it still add up? | It answers from the table. When everything it can check fits, it gives the total. Otherwise it names what does not fit. It says Yes only when it can judge every sentence that names a team or a figure. It quotes the others every time and asks you to check them. |
| Write a first draft: Red 90, Blue 110, Gold 130, plan 400. | It writes a heading, a table with every team, the total and the plan, and sentences on the leader and the reserve into an empty report. It takes a name and a number that stand together, such as “Blue made 165”. Without figures it uses examples and says so. |

It never guesses a figure and brings in none of its own, apart from the examples in a first draft. A team that is not in the table, a figure without a number or with two, and a cell it cannot calculate with each get a question or a reason instead.

**Type a figure yourself.** The report names the places whose numbers changed. The host looks at each of them with every write. What fits the table is settled at once, and neither the notice nor Approve asks about it. Any other sentence stays in the notice until you choose **It fits**, whatever you type in it. Correct a total by hand, and the next figure asks about it again. The notice is a reminder: a sentence that you add yourself was written by no change, so it brings none. Ask **Does it still add up?** to hear about it.

**Type while it edits.** Change a sentence the assistant will change, within the three seconds. Your words stay, and its version becomes a suggestion. A sentence you add beside its words is no conflict, so both stay.

**Mode.** The button under the message holds Read, Auto and Full. In Read the assistant changes and sends nothing. In Full it does not ask. Full is on the list because this example turned it on.

**Workspace options** is a dialog of settings. Choose whether the report or the chat is large and on which side the other one stands. Hide the task list, let the assistant only suggest for the open report, and choose colours, language and the browser's own menus. The colours follow the system and the language follows the browser until you choose. The browser remembers these choices, except the one about suggestions, which belongs to the report.

**Try what can go wrong**, a link at the end of the options, opens a second dialog: read-only access, a hidden conversation, a save that fails, a report that does not open, and a sentence that someone else changes. A line below the buttons says what to expect. The dialog stays open, so you can set several.

In a narrow window one pane fills the screen. The menu button opens the tasks, and a text button leads to the other pane. Use the menu beside any task, saved document or result, right-click it or press Shift+F10. This host adds **Swap report and chat** to the menu of a task where both are on screen. **Rename** on a saved document changes only the reader’s label. The report title, revision history and approval stay intact.

A task in the list says when its assistant waits for you, works or has a new answer. A new report joins the saved documents with its first saved revision. Its row names the approved revision, or else the last one that you saved.

A second tab shows what you type in the first one after about a second.

### Two arrangements of the same parts

The start page is the workspace as it comes. `?surface=custom` is another app from the same public exports: the text without cards, every change in a pane of its own, comments below them, and rows in the chat that mark their places while pointed at and keep Undo behind a swipe. A press on a row shows the places. After Undo, Redo is in the menu of the row. On a phone a switch at the bottom leads to the four panes. The two share the connection to the host and the options dialog. Neither needs a helper of the other.

### Open one part

Append a query to the root URL to mount one part independently.

| Query | What opens |
| --- | --- |
| `?surface=custom` | The second arrangement, with a different theme and copy, and a host URL codec |
| `?surface=library` | Task and document list without loading chat or the report editor |
| `?surface=editor` | Persisted report panel with independent reading position and write recovery |
| `?surface=preview` | Isolated read-only rendition without loading the editor |
| `?surface=comparison` | Latest saved revision and working draft |
| `?surface=chat` | First task’s persisted conversation |

### A chat without a server

[one-page.ts](src/one-page.ts) connects a model, a session manager and a chat store inside one page. [note-tool.tsx](src/note-tool.tsx) gives that chat a tool and the row that the tool leaves in the answer. No view of this example opens them. The README of [chat-ui](../../packages/chat-ui/README.md#a-chat-in-one-page) shows and explains both, and a test keeps the code the same.

## Seams

### Storage and scope

The host stores reports, views, grants, operation receipts, session handles and conversation events in SQLite under the system temporary directory. The default path is `$TMPDIR/keel-workspace-example/workspace.db`. Reusing the same directory resumes the workspace until temporary files are cleared. To start separately, choose a new ID and open the root URL in a new tab.

```sh
KEEL_WORKSPACE_ID=second pnpm --filter @keel-kit/workspace-example dev
```

Run one server at a time in a checkout. Vite allows no second one in the same folder, so stop the first before you start another ID. Browser local storage holds the view settings, and unsent messages by workspace and session key. If browser storage is blocked, unsent messages last only in memory. This example assumes a single trusted local author. Typing sends a patch against an acknowledged generation and gets a small acknowledgement. SQLite keeps a replayable receipt for each operation. The browser warns before leaving with outstanding work when the browser permits it. Dismissing that warning can lose edits held only in memory. Use a separate authenticated principal and retention policy in a deployed host.

### Host adapters

- [server-store.ts](src/server-store.ts) checks grants and operation identity inside SQLite transactions. An identical retry returns its original outcome if access still permits it. A conflicting operation leaves the current document intact. The chat announces what the assistant did, and the revisions that somebody saved. It does not announce a revision that a restore kept, which is listed in the history, or a suggestion that the author wrote, which is in the report.
- [server-sessions.ts](src/server-sessions.ts) runs keyed agent sessions on the Messages backend and streams the event log. The assistant's four tools are here: read, edit, suggest and send. An edit is written against the draft that the assistant read, and names the turn and the message it answers, which the backend passes to the tool. Results reach the chat through a transactional outbox with idempotent publication. After a restart the conversation, its mode and its history are still there. An answer that was cut off keeps what it had already done.
- [assistant.ts](src/assistant.ts) is the script. It sees the report only through its tools, as a model would. [request.ts](src/request.ts) reads what a message asks for, [asks.ts](src/asks.ts) picks the one that the message box suggests, [figures.ts](src/figures.ts) calculates, [look.ts](src/look.ts) settles the places that still fit after a write, and [sentences.ts](src/sentences.ts) holds every answer in both languages. [tools.ts](src/tools.ts) has the shapes the tools take and answer. Their labels in the chat are in [copy.ts](src/copy.ts).
- [report-client.ts](src/report-client.ts) connects document, resume, task and origin ports to the server. [client.ts](src/client.ts) adds the chat stores and session feeds. A lightweight status request every second checks for changed permissions and for drafts that moved on.
- [main.tsx](src/main.tsx) chooses the [library](src/library-app.tsx), [report-only](src/report-app.tsx), [workspace](src/workspace-app.tsx) or [second arrangement](src/desk-app.tsx) entry. All share the [renderer](src/surface.tsx) and the stored [settings](src/settings.ts). Both arrangements take their connection from [host.tsx](src/host.tsx). The library loads the [route binding](src/routes.ts) on selection to open a task or revision in the workspace. Only an editor mount imports the ProseMirror adapter.

## Testing

Run `pnpm exec vitest run tools/workspace-example/test` from the repository root to exercise the SQLite contracts and the assistant's edits.

## Lessons

An author keeps typing while an assistant works. Let it write against the draft it read, and let the document decide what still fits. Whatever collides waits as a suggestion.

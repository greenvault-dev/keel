# Report workspace example

## Purpose

Start a presentation from a topic, write a report or check a workbook. Optionally connect their figures and review a correction.

## Install

Run the example from the repository root after installing the workspace dependencies with the pinned Node and pnpm versions.

```sh
pnpm --filter @keel-kit/workspace-example dev
```

Open the loopback URL printed by Vite. Use only fictional data. The local process grants the browser a single example author session. The assistant follows a script. It uses no credentials and calls nothing outside this computer.

## API

### Start with a topic

Choose **New task** and **New presentation**. Enter a topic to open a three-slide discussion template. Select a thumbnail and ask **Set title to Welcome aboard** or **Set body to Choose a mentor for each volunteer**. Save a revision to return to it later. The script supplies a template and edits the selected slide. It does no research.

### Send a file

For PDF, install Chromium once with `pnpm --filter @keel-kit/ui-web exec playwright install chromium` from the repository root. Open the actions menu of the document, workbook or presentation and choose **Export**. Check the version and expand the exclusions before downloading. The preview shows the content. The printer decides page breaks.

- In a presentation, use **Hide from audience** on a spare slide. The PDF has one page per visible slide. Speaker notes stay with the author.
- For a document, choose PDF for a fixed copy or DOCX for editable text and tables. The shift report marks one specific paragraph as an author note. Other prose is public by default.
- In a workbook, inspect formulas before downloading XLSX. Fix calculation errors in the original. The chart remains editable and its styling can change in another editor.

Files include no chat, comments or revision history. Linked values are fixed at the selected version. Reopen the original to continue working.

### Brief a team

Open **Shift totals report** at its approved revision and choose **Create presentation**. The outline shows the source revision. Edit a takeaway, reorder slides or open a thumbnail to change the layout. **Suggest an edit** previews two scripted alternatives. In chat try **Suggest a question** or **Set title to Shift update**. The script works on the selected slide. The sample deck uses English text.

Write a private speaker cue. In **Rehearse**, open **Audience view** and share only that window. Use the arrow keys to advance and Escape to return. The active slide is part of the reading position. The audience window and rehearsal timer are temporary. Save a revision to keep a named point in history. A slide's **History** can restore its earlier content and layout while keeping today's notes.

### Follow a correction

In **Shift workbook**, select C2 and extend to C4 with Shift and the down arrow. Choose **Insert in report**. Copy values for a fixed snapshot or link them to review later changes. Insertion saves a new revision of **Shift totals report**. To carry a link into a briefing, choose **Open draft** and **Create presentation** there. A deck made from the earlier approval stays independent.

Change Gold to 145 in the workbook and save a revision. Open **Source and affected places** to see calculations, exact source revisions and original requests. Expand a group and choose what to update. Check the remaining text and speaker notes. The last refresh can be undone while that draft is unchanged. Restoring an earlier workbook revision offers another review.

The example recognizes one selection of team counts in C2:C4, the shift report and its generated briefing. It checks generated wording and flags ambiguous changes for manual review. It cannot infer dependencies in arbitrary writing. The example access switch hides source inspection while the author retains access to their own documents.

### Check a calculation

Open **Shift workbook**. Select E5 to see how the rounded percentage relates to the calculation. Select C5 and ask **Explain this** in the chat. The script also understands **Explain E5**, **Gold made 145** and **Suggest C2:C4 to 125, 150, 145**. The last request proposes one change to the whole range.

To correct a figure by hand, select its cell, type a new input and press Enter. Escape cancels the draft input. Try `=AVERAGE(E2:E4)` in E5. Compare a change with the last save or inspect an assistant edit directly. **Shared scale** compares bar lengths on one axis. **Fit each** shows each chart with its own bounds. Undo an assistant edit on its change to keep a later note. Use history to restore a whole revision.

### Work with the reports

**Output audit** starts with a shift report that the assistant wrote and somebody approved, and a draft with an author note and a comment on the leading team. The report knows what the total and the sentences were worked out from, so the first figure you type into it brings a notice. **Capacity check** has its own conversation and report, that the assistant wrote too, with three suggestions that wait. **New task** opens a blank report and its chat at once. The task goes by the first words of its first message, and the report by its first line until it is saved. **Rename** sets a name of your own.

Ask the assistant in the chat, in English or German. It answers in the language of the request and knows only these few. Anything else, such as moving a sentence, gets an answer that lists them and changes nothing. A question never changes the report. Beside a request it gets its answer in the same reply, and one sentence says when a part of the message was left out. The empty message box suggests a request that does something in the open report.

| Say | What happens |
| --- | --- |
| Blue made 165, not 150. | It reads the report, takes about three seconds and changes this figure, the total and the sentences that state them. The row in the answer has Show and Undo, and Redo after that. It also says when a comment lost its place. One message can name several teams. |
| Correct the report. | It brings the total and the sentences it can calculate in line with the table as it stands, with what you typed into it. It changes no row. When everything fits, it says so. Any other sentence that names a team or a figure stays, and the answer quotes it and asks you to check it. |
| Suggest Gold 160. Suggest the changes. | The report stays as it is. The changes wait as suggestions, and Show opens the first one. Without a figure it suggests what Correct the report would change. The answer quotes the sentences that it cannot judge here too. |
| Add a source note: … Add a note: … | It adds a paragraph with your words. Without any it asks for them. |
| Send the report to Mira. | “The shift lead” means Mira and “the customer” means Noor. Anybody else needs an address. The app marked this step to ask first, so Auto asks, with the recipient and the address, the report and the version. While suggestions are open, the question says how many are not included, and so does the answer. A draft with unsaved changes is saved as a revision and that one goes out. When the total or a sentence does not fit the table, it says so first and asks whether to correct the report or to send it as it is. The question quotes conflicting sentences and warns when the draft differs from a requested saved version. Full waits for the initiating tab to store the draft. If that fails or the tab does not answer within 15 seconds (an estimated limit), the send is held. An explicit revision stays pinned. Nothing is really sent. |
| Which revision did Mira get? | It answers from what it sent in this chat. |
| Who led the shift? Does it still add up? | It answers from the table. When everything it can check fits, it gives the total. Otherwise it names what does not fit. It says Yes only when it can judge every sentence that names a team or a figure. It quotes the others every time and asks you to check them. |
| Write a first draft: Red 90, Blue 110, Gold 130, plan 400. | It writes a heading, a table with every team, the total and the plan, and sentences on the leader and the reserve into an empty report. It takes a name and a number that stand together, such as “Blue made 165”. Without figures it uses examples and says so. |
| Check the figures against the team logs in the background, then send the report to Mira. | A task of its own does this, see below. Without “in the background” it works in the chat you are in. Leave the sending out, or say “Suggest” to get suggestions only. |

It never guesses a figure and brings in none of its own, apart from the examples in a first draft. A team that is not in the table, a figure without a number or with two, and a cell it cannot calculate with each get a question or a reason instead.

**Type a figure yourself.** The report names the places whose numbers changed. The host checks unchanged statements when the figures change and edited statements when you leave their paragraph. This keeps a correct number typed on the way to a different one from answering early. Confirm one place with **It fits** and take the answer back with **Undo**. A task already running leaves a conflicting correction as a suggestion. The notice waits while the task corrects that place. Any other sentence stays in the notice until you choose **It fits**, whatever you type in it. Correct a total by hand, and the next figure asks about it again. The notice is a reminder: a sentence that you add yourself was written by no change, so it brings none. Ask **Does it still add up?** to hear about it.

**Type while it edits.** Change a sentence the assistant will change, within the three seconds. Your words stay, and its version becomes a suggestion. A sentence you add beside its words is no conflict, so both stay.

**Hand over a job.** Ask it to check the figures in the background. A task named **Check team logs** appears in the list and as a row in the chat, and you go on where you are. It reads the invented team logs, corrects each figure that differs, brings the total and the sentences in line and asks before it sends. The row says where it stands and offers Open, Stop and Continue. Once it has finished, Show and Undo stand for all of its edits. Under the name of the task, a press opens its steps and what it may change and read. The row then also says whether the report was sent, such as **5 places · sent to Mira**. The closing words name what still stands of its changes, and every figure of yours that differs from the logs. When there is nothing to change, it says so and records no edit.

- **Write to it while it works.** It reads your message after the step it is on. “Red made 125” counts more than the logs, and “Don’t send it” keeps the report with you.
- **Type in the report meanwhile.** It always works on the report as it is then. A place that you change between your request and the end of the job keeps your words, also through Stop, a crash and Continue. The version of the assistant waits there as a suggestion, and the task does not send until you have decided.
- **Before it sends.** What goes out is the draft as you see it, so **Allow once** first stores what you typed. If that fails, nothing is sent and the question stays open. It says so until your text is saved. While suggestions are open, the question says how many are not included. A message that the assistant has not read yet comes first too: it reads it, acts on it and asks again if the report should still go out. The step then reads **Not sent**, with the reason. The same happens when the figures changed after it had read them.
- **Stop and Continue.** What was done stays. Continue goes on at the step it was on. A question in between is answered, and “Continue” takes the job up again.
- **Its result.** Whenever the task ends after an edit, also by Stop, by the limit or by a restart, its chat keeps a link to the report as the task left it.

**Mode.** The button under the message holds Read, Auto and Full. In Read the assistant changes and sends nothing. In Full it does not ask. Full is on the list because this example turned it on.

**Workspace options** is a dialog of settings. Choose whether the report or the chat is large and on which side the other one stands. Hide the task list, limit what each task may use, let the assistant only suggest for the open report, and choose colours, language and the browser's own menus. The colours follow the system and the language follows the browser until you choose. The browser remembers these choices, except two: the one about suggestions belongs to the report, and the limit is kept by the host.

**A limit.** With the limit on, a check in the background reaches it about halfway. The task pauses, and **Raise and continue** in its chat lets it finish. The details of the task show the share that is used. The prices behind it are invented, and nobody sees an amount. What a task has used before counts too, so an older one can be at its limit as soon as you turn it on.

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
| `?surface=chat` | The newest conversation that a person opened. The row of a started task leads to its conversation |

### A chat without a server

[one-page.ts](src/one-page.ts) connects a model, a session manager and a chat store inside one page. [note-tool.tsx](src/note-tool.tsx) gives that chat a tool and the row that the tool leaves in the answer. No view of this example opens them. The README of [chat-ui](../../packages/chat-ui/README.md#a-chat-in-one-page) shows and explains both, and a test keeps the code the same.

## Seams

### Storage and scope

The host stores reports, views, grants, operation receipts, session handles and conversation events in SQLite under the system temporary directory. The default path is `$TMPDIR/keel-workspace-example/workspace.db`. Reusing the same directory resumes the workspace until temporary files are cleared. To start separately, choose a new ID and open the root URL in a new tab.

```sh
KEEL_WORKSPACE_ID=second pnpm --filter @keel-kit/workspace-example dev
```

To see what a crash does, give the host a pause between an effect and the note of its result. End the process within that time, start it again without the pause and press **Continue** in the interrupted task. The edit is there once.

```sh
KEEL_WORKSPACE_ID=crash KEEL_WORKSPACE_HOLD_MS=30000 pnpm --filter @keel-kit/workspace-example dev
```

Run one server at a time in a checkout. Vite allows no second one in the same folder, so stop the first before you start another ID. Browser local storage holds the view settings, and unsent messages by workspace and session key. Session storage holds report text that could not be saved, so it returns after a reload of the same tab. If browser storage is blocked, unsent messages last only in memory. This example assumes a single trusted local author. Typing sends a patch against an acknowledged generation and gets a small acknowledgement. SQLite keeps a replayable receipt for each operation. The browser warns before leaving with outstanding work when the browser permits it. Dismissing that warning can lose edits that are still on their way. Use a separate authenticated principal and retention policy in a deployed host.

### Host adapters

- [server-store.ts](src/server-store.ts) checks grants and operation identity inside SQLite transactions. An identical retry returns its original outcome if access still permits it. A conflicting operation leaves the current document intact. One that was written for an older draft is always answered as a conflict, so the author’s text can be put on the present one. A chat announces what its own assistant did. A revision that somebody saved stands in the chats that a person opened for the report, and not in a task that a chat started. A new task, its first message and the row that leads to it are written together, once for each call. A chat does not announce a revision that a restore kept, which is listed in the history, or a suggestion that the author wrote, which is in the report.
- [server-sessions.ts](src/server-sessions.ts) runs keyed agent sessions on the Messages backend and streams the event log. The assistant's tools are here. Each checks what the facts of the task allow: the reports in `documentIds`, the sources in `reads`, and no way to start another task from one that a chat started. A tool with an effect takes its IDs from the call and can say after a crash what became of it, so nothing happens twice. An edit is written against the draft that the assistant read, and names the turn and the message it answers, which the backend passes to the tool. Results reach the chat through a transactional outbox with idempotent publication. After a restart the conversation, its mode and its history are still there. An answer that was cut off keeps what it had already done and waits for Continue.
- [limit.ts](src/limit.ts) is the store for the budget of each task in SQLite, with an invented price table. It counts letters, because a script reports no use.
- [assistant.ts](src/assistant.ts) is the script. It sees the report only through its tools, as a model would. [talk.ts](src/talk.ts) finds in the conversation what still waits for an answer, [job.ts](src/job.ts) goes through the steps of a check, [logs.ts](src/logs.ts) holds the invented logs, [answers.ts](src/answers.ts) words what came of a request, [request.ts](src/request.ts) reads what a message asks for, [asks.ts](src/asks.ts) picks the one that the message box suggests, [figures.ts](src/figures.ts) calculates, [look.ts](src/look.ts) settles the places that still fit after a write, and [sentences.ts](src/sentences.ts) holds every answer in both languages. [tools.ts](src/tools.ts) has the shapes the tools take and answer. Their labels in the chat are in [copy.ts](src/copy.ts).
- [report-client.ts](src/report-client.ts) connects document, resume, task and origin ports to the server. [client.ts](src/client.ts) adds the chat stores and session feeds. A lightweight status request every second checks for changed permissions and for drafts that moved on.
- [main.tsx](src/main.tsx) chooses the [library](src/library-app.tsx), [report-only](src/report-app.tsx), [workspace](src/workspace-app.tsx) or [second arrangement](src/desk-app.tsx) entry. All share the [renderer](src/surface.tsx) and the stored [settings](src/settings.ts). Both arrangements take their connection from [host.tsx](src/host.tsx). The library loads the [route binding](src/routes.ts) on selection to open a task or revision in the workspace. Only an editor mount imports the ProseMirror adapter.

## Testing

Run `pnpm exec vitest run tools/workspace-example/test` from the repository root to exercise the SQLite contracts, the assistant's edits, and tasks in the background through a stop, a limit and a crash.

## Lessons

An author keeps typing while an assistant works. Let it write against the draft it read, and let the document decide what still fits. Whatever collides waits as a suggestion.

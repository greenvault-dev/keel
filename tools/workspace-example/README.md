# Report workspace example

## Purpose

Work on two independent reports, inspect their source requests and try a correction against an editable draft.

## Install

Run the example from the repository root after installing the workspace dependencies with the pinned Node and pnpm versions.

```sh
pnpm --filter @keel-kit/workspace-example dev
```

Open the loopback URL printed by Vite. Use only fictional data. The local process grants the browser a single example author session. It runs a scripted assistant without credentials, external calls or tool execution.

## API

### Work with the reports

**Output audit** starts with an approved shift report, a draft with an author note, a comment on the leading team and a proposed correction. The Gold tally fell from 180 to 130. The total changes from 450 to 400, Blue takes the lead and the reserve rises to 100. You can decide on the heading separately. **Capacity check** has its own conversation and report about a plan of 500 units.

Use **Tasks** to change investigations or start a blank report. **Saved documents** opens a report independently of chat. The request attached to a revision identifies the exact turn and prompt, even when a later message exists. Saving a revision leaves pending decisions alone. Approval freezes a copy of the selected revision. Continue editing in the draft.

**Workspace options** lets you request another correction, switch to read-only access, hide source history, interrupt the next document write, fail the next report load or simulate a concurrent change. The last option really changes the stored draft. Messages in chat also trigger the scripted calculation regardless of their wording. The assistant captures the draft when the message arrives and responds after a short delay. It checks the fixed example figures, with a source reminder for blank reports. It does not interpret arbitrary prompts or synchronize the two reports.

### Open one part

Append a query to the root URL to mount one part independently.

| Query | What opens |
| --- | --- |
| `?surface=library` | Saved document list |
| `?surface=editor` | Editable in-memory copy, reset on reload |
| `?surface=preview` | Isolated read-only rendition |
| `?surface=comparison` | Latest saved revision and working draft |
| `?surface=chat` | First task’s persisted conversation |

## Seams

### Storage and scope

The host stores reports, views, grants, operation receipts, session handles and conversation events in SQLite under the system temporary directory. The default path is `$TMPDIR/keel-workspace-example/workspace.db`. Reusing the same directory resumes the workspace until temporary files are cleared. To start separately, choose a new ID and open the root URL in a new tab.

```sh
KEEL_WORKSPACE_ID=second pnpm --filter @keel-kit/workspace-example dev
```

Run one server per ID. Browser local storage holds unsent messages by workspace and session key. If browser storage is blocked, unsent messages last only in memory. This example keeps full local history and receipts and assumes a single trusted local author. Use a separate authenticated principal and retention policy in a deployed host.

### Host adapters

- [server-store.ts](src/server-store.ts) checks grants and operation identity inside SQLite transactions. A successful retry returns its original result. A conflicting operation leaves the current document intact.
- [server-sessions.ts](src/server-sessions.ts) runs keyed agent sessions and streams the event log. Saved outputs and suggestions use a transactional outbox with idempotent publication. On restart the host reconciles completed turns and unpublished references. Interrupted turns leave the draft intact.
- [client.ts](src/client.ts) connects the document, resume, task and origin ports to the server and binds chat stores to the session feeds. A lightweight status request checks for changed permissions and background updates without opening a conversation.
- [main.tsx](src/main.tsx) supplies the components, editor, preview, navigation and example controls to the workspace.

## Testing

Run `pnpm exec vitest run tools/workspace-example/test` from the repository root to exercise the SQLite contracts.

## Lessons

A conversation can advance while a report stays open. Capture the target when the request starts and show a comparison if that target changes.

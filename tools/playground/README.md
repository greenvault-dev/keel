# Keel guide

## Purpose

Browse the local reference, edit UI specimens and exercise small application examples. This workspace tool is a Vite application.

## Install

Run `pnpm install --frozen-lockfile` from the toolkit root, then `pnpm guide`. Open the local URL printed by Vite.

## API

Use the search field for package names, exported symbols, components and examples. Package pages distinguish designs from built entries and show platform and peer information. The agent guide uses the same reference as the CLI.

The playground opens a specimen by name, such as `#playground/button/primary:rest`. Change its props, theme or viewport and copy the resulting TSX. Replay sends a new gesture to transient specimens. The preview keeps links local. Sample callbacks illustrate events, and the consuming app supplies business behaviour.

"Chat modes" (`#modes`) shows five chats: an app with Keel's three modes, one with modes of its own, one that only answers and has no control, and one each on Claude Code and Codex. The first three run the real session manager and Messages adapter in the browser, with a scripted model and small tools. The two engine chats use a stand-in that follows the engine's modes. When a plan is approved, a mode chosen while it waited stays, as on the real engine. Press the prompts, change the mode during an answer, and compare the changed value and the list of sent items.

"Started tasks" (`#tasks`) shows a chat, the task that it starts and the notes that the task changes, without a workspace. The row of the task and the line with its steps come from `@keel-kit/workspace/results`. Stop the task and continue it, write to it while it works, let it reach a limit, and undo its edit.

The gallery has a report with its list of changes beside it and an assistant that edits it, and a page with a grouped menu, a menu of choices, tags and a settings dialog.

## Seams

Discovery generates the package reference. The renderer interprets catalogue slots and owns state gestures. Each preview runs inside its own viewport. The gallery pairs the actual chat store, navigator, browser auth client and reload holds with in-memory fixtures. Refresh resets the examples, except on the page "Chat modes", which keeps its chats in the browser's local storage. "Start again" clears one and keeps its mode. The demos make no model calls, create no accounts, run no shell commands and register no worker.

## Testing

Run `pnpm --filter @keel-kit/playground typecheck`. Build discovery before running `pnpm --filter @keel-kit/playground build`. Compare the guide on narrow and desktop screens and operate the controls with a keyboard.

## Lessons

A transient state can finish before a reader inspects it. Keep the gesture instructions and replay control beside the specimen, and show the observed renderer state separately.

## Theme studio

Open Theme studio from the guide navigation or visit `#studio`. Try Sea glass, Clay or Paper, lock a section, or start with a colour. Compare a draft with a saved version and reopen exported Studio projects from History. The local examples use a tab-local memory store. For disk-backed editing see the [standalone host](../../packages/theme-studio/README.md).

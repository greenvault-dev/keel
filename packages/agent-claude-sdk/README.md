# @keel-kit/agent-claude-sdk

## Purpose

Run a Claude Agent SDK query per turn with a host-provided API key. The exact SDK dependency is 0.3.326 with bundled Claude Code 2.1.326. Subscription credentials and OAuth tokens are unsupported.

## Install

```sh
pnpm add --save-exact @keel-kit/agent-claude-sdk@<version>
```

Install matching toolkit peers including proc, Zod 4 and the SDK's peers. Keep the platform-specific optional native package installed. Use a POSIX host for the default spawner.

## API

```ts
import { createClaudeSdkBackend } from "@keel-kit/agent-claude-sdk";

const backend = createClaudeSdkBackend({
  credential: { kind: "api_key", read: readApiKey },
  hooks: ({ turnId, context }) => makeHooks(turnId, context),
});
const session = backend.start(spec, deps);
```

Wait for `session_ready`. Send one prompt at a time. The SDK keeps input open until idle and applies pending settings on the next send. Each turn may narrow tools, append instructions and supply context to in-process tools and hooks. In-process tools also get the `callId` of the model's call when the engine names it, which has not been confirmed in a live run. Only whole remote servers can be selected. A named exclusion suppresses the server. Handle permission and question requests before waiting for completion. Call `session.stop()` on shutdown. A turn lasts until the subagents it started have finished, their questions included. A spec that cannot start ends in `session_exited` with the reason `spec_rejected` and a message that says why.

### Modes

`session_ready` offers the engine's permission modes in this order, the strictest first, and `settings.mode` is the current one.

| Token | What the engine does |
| --- | --- |
| `plan` | reads and works out a plan; the person approves leaving it |
| `default` | asks before each call that may change something |
| `acceptEdits` | changes files in the working directory without asking |
| `auto` | the engine's own safety check decides |
| `bypassPermissions` | runs everything; offered only with `unrestricted: true` |

The adapter reads no personal settings, so a session starts in `spec.settings.mode` or in `default`. A configured mode applies from the next turn. When the engine changes the mode during a turn, for example after the person approves a plan, one `settings` event reports it and the next turn starts in it. Leaving a plan leads back to the mode the turn planned from: `default` for a turn that started in `plan`, and the mode of the turn when Claude began to plan by itself. A mode the person chose during the turn goes out with the approval instead, so the rest of the answer already runs in it. If that mode is `plan` itself, the answer goes on in `default`. The models are unknown before the first turn, so `auto` is always offered. If the engine cannot use it, the first frames of the turn report the mode it took.

Without `unrestricted`, a start in `bypassPermissions` becomes one in `default` with one notice of kind `mode_not_offered`, and `configure` refuses that mode.

`capabilities().hostPolicy` is `{ mode: "default" }`: in that mode the engine asks the host before file changes, commands that write, web access outside the documentation sites it trusts, workflows and in-process or connected tools. With `hostPolicy: true` in the spec, which a session manager with modes of its own sets, it also asks before scheduled prompts, new or removed worktrees, messages to other agents, pages of those documentation sites, and resources of connected servers. A policy may answer all of these. The engine still decides alone about:

- reading in the working directory, including shell commands that only read
- listing scheduled prompts and other agent sessions
- starting a subagent, whose calls ask as usual, and entering plan mode, which a session manager with its own modes leaves again

Leave a tool out through `spec.tools` when the host may not permit it. Personal settings are never loaded, so no rule of a person answers for the host. Settings an organisation manages still apply.

The same calls reach the person as on `@keel-kit/agent-claude-cli`. The pinned SDK passes the type of a reason to its callback although its own types leave the field out, and the adapter reads it. A reason text without a type counts as a decision for the person.

## Seams

Treat the spawner, hooks, query and history readers as trusted host code. The key goes to the CLI through descriptor 3. It stays out of argv and query options. Inherited environment passes PATH, LANG, LC_ALL, TZ and TMPDIR. Provider overrides in an explicit environment are rejected. Settings sources are empty, even on inherit, and strict MCP is always on. Explicit plugin selection and write fencing are rejected. Tool availability and native permission prompts are separate controls.

By default the backend creates a fresh configuration directory for each query, linking its projects tree under the toolkit state root. Supply ConfigDirs and matching history readers when using another identity or storage location. History reconstructs content from saved messages. Keep the event log for authoritative outcomes, usage, decisions and client ids.

## Testing

`/testing` provides `conformance` for synthetic roles and `createRecordedQuery(url)` for JSON arrays of scrubbed SDK messages. The included plain turn came from the real SDK against a fake loopback provider. No model or account is required for the tests.

## Lessons

A result can precede further work. Keep the last result through idle and finish cleanup before advertising the end of the turn.

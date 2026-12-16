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

Wait for `session_ready`. Send one prompt at a time. The SDK keeps input open until idle and applies pending settings on the next send. Each turn may narrow tools, append instructions and supply context to in-process tools and hooks. Only whole remote servers can be selected. A named exclusion suppresses the server. Handle permission and question requests before waiting for completion. Call `session.stop()` on shutdown.

## Seams

Treat the spawner, hooks, query and history readers as trusted host code. The key goes to the CLI through descriptor 3. It stays out of argv and query options. Inherited environment passes PATH, LANG, LC_ALL, TZ and TMPDIR. Provider overrides in an explicit environment are rejected. Settings sources are empty, even on inherit, and strict MCP is always on. Explicit plugin selection and write fencing are rejected. Tool availability and native permission prompts are separate controls.

By default the backend creates a fresh configuration directory for each query, linking its projects tree under the toolkit state root. Supply ConfigDirs and matching history readers when using another identity or storage location. History reconstructs content from saved messages. Keep the event log for authoritative outcomes, usage, decisions and client ids.

## Testing

`/testing` provides `conformance` for synthetic roles and `createRecordedQuery(url)` for JSON arrays of scrubbed SDK messages. The included plain turn came from the real SDK against a fake loopback provider. No model or account is required for the tests.

## Lessons

A result can precede further work. Keep the last result through idle and finish cleanup before advertising the end of the turn.

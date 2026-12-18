# @keel-kit/agent-claude-cli

## Purpose

Run a personal Claude Code CLI login as a persistent interactive stream-json session. This release pins 2.1.326. The API-key adapter is `@keel-kit/agent-claude-sdk`.

## Install

```sh
pnpm add --save-exact @keel-kit/agent-claude-cli@<version>
```

Install compatible toolkit peers, including proc for agent-stdio/node. Install the engine explicitly with `ensureEngine` or keel-pin. Launch verifies the pin on disk and never searches PATH. The pin covers Linux x64 and arm64 and macOS arm64.

## API

```ts
import { createClaudeCliBackend, ensureEngine } from "@keel-kit/agent-claude-cli";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";

const installed = await ensureEngine({ cacheRoot });
if (!installed.ok) throw new Error(installed.error.message);
const backend = createClaudeCliBackend({ cacheRoot, spawner: nodeSpawner, entrypoint });
const session = backend.start(spec, deps);
```

Wait for `session_ready` before sending. A second send queues behind the active turn. Configure one setting per command. Check pending outcomes and answer permission or question events by their request keys. Use `session.control.request("get_settings", {})` and `session.control.onFrame` for engine controls. Stop the session when finished.

Restrictive tool choices turn off inherited MCP and filter explicit servers. In-process tools can be selected individually. A remote server must be allowed as a whole. A named exclusion suppresses that entire remote server. Explicit plugin selection and write fencing are rejected. Inherited settings and the operator's hooks can grant permissions before Claude asks. A restrictive catalog controls availability. It does not force every tool through a permission prompt.

## Seams

`resolveHome(env)` locates the operator's configuration. By default history reads its projects directory. For isolated runs pass `createConfigDirs({ root, sessionsStore, env })` and provision authentication separately. The temporary directory links only the persistent projects tree. A split-uid launcher supplies its matching ChildFs and directory owner. Raw taps see sensitive unredacted controls, including remote MCP configuration. Never log them.

## Testing

`keel-claude-probe --version` prints the installed adapter package version without running the probe. The snapshot reports the engine version.

`/testing` exports the synthetic conformance factory, scenarios and replay dialect. The tests also replay a scrubbed plain turn captured from the pinned binary with a loopback fake provider. Run `keel-claude-probe --cache <cacheRoot> --isolation --limits` to compare the offline probe against contract.json. `--snapshot` prints a candidate snapshot. `--candidate <bin>` executes a trusted alternative in a throwaway home.

The recorder stays in the source checkout. Run `node --conditions=keel-source packages/agent-claude-cli/test/record.ts plain_turn <cacheRoot>` from the workspace. It also supports `inproc_tool`. Review the projected JSON before saving a new fixture.

## Lessons

The initialize response precedes the first prompt. The system init frame follows it. Waiting for the latter before accepting a prompt would deadlock startup.

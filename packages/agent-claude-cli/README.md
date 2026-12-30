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

Wait for `session_ready` before sending. A second send queues behind the active turn, and a `withdraw` takes it back until then. An interrupt gives back every message that waits, so that none of them starts the next answer. In-process tools get the `callId` of the model's call when the engine names it, which has not been confirmed in a live run. Configure one setting per command. Check pending outcomes and answer permission or question events by their request keys. Use `session.control.request("get_settings", {})` and `session.control.onFrame` for engine controls. Stop the session when finished.

Restrictive tool choices turn off inherited MCP and filter explicit servers. In-process tools can be selected individually. A remote server must be allowed as a whole. A named exclusion suppresses that entire remote server. Explicit plugin selection and write fencing are rejected. Inherited settings and the operator's hooks can grant permissions before Claude asks. A restrictive catalog controls availability. It does not force every tool through a permission prompt.

A subagent can go on when the answer has ended. Its open question then stays open, marked `subagent`, and the answer reaches it. After that answer the chat is working until the subagent is done, and a new message waits that long. During a turn an interrupt stops the subagents too, and the engine takes their questions back. Between turns it is refused with `not_ready`; deny the open question instead.

A spec the engine cannot start ends in `session_exited` with the reason `spec_rejected` and a message that says why, such as a mode that does not exist or a handle that another backend saved.

### Modes

`session_ready` offers the engine's permission modes in this order, the strictest first, and `settings.mode` is the current one.

| Token | What the engine does |
| --- | --- |
| `plan` | reads and works out a plan; the person approves leaving it |
| `default` | asks before each call that may change something |
| `acceptEdits` | changes files in the working directory without asking |
| `auto` | the engine's own safety check decides |
| `bypassPermissions` | runs everything; offered only with `unrestricted: true` |

`auto` is left out when the engine lists its models and none of them supports it. A session without `spec.settings.mode` starts where the person's settings say. The engine can change the mode by itself, for example when the person approves a plan: it goes back to the mode before the plan, or stays in the one the person chose while the plan waited for approval. Every change arrives as one `settings` event. A mode from the person's settings that is not offered, such as `dontAsk`, is reported as it is.

Without `unrestricted`, a session that would start in `bypassPermissions` starts in `default` and emits one notice of kind `mode_not_offered`. `configure` and the control client refuse that mode. With `unrestricted: true` the process starts with the flag that allows the switch.

`capabilities().hostPolicy` is `{ mode: "default" }`: in that mode the engine asks the host before file changes, commands that write, web access outside the documentation sites it trusts, workflows and in-process or connected tools. With `hostPolicy: true` in the spec, which a session manager with modes of its own sets, it also asks before scheduled prompts, new or removed worktrees, messages to other agents, pages of those documentation sites, and resources of connected servers. A policy may answer all of these. The engine still decides alone about:

- reading in the working directory, including shell commands that only read
- listing scheduled prompts and the person's other agent sessions
- starting a subagent, whose calls ask as usual, and entering plan mode, which a session manager with its own modes leaves again

Leave a tool out through `spec.tools` when the host may not permit it. The same holds for tools the engine offers only to a signed-in account, which the probe does not cover.

With `hostPolicy` the spec must pass `settingSources: []`. The person's allow rules, hooks and sandbox would otherwise answer before the app does. Anything else ends in `spec_rejected`. Settings an organisation manages still apply. The app's own `settings` count too: `sandbox.autoAllowBashIfSandboxed` lets sandboxed commands run unasked. Without `hostPolicy` the person's rules count as before.

## Seams

`resolveHome(env)` locates the operator's configuration. By default history reads its projects directory. For isolated runs pass `createConfigDirs({ root, sessionsStore, env })` and provision authentication separately. The temporary directory links only the persistent projects tree. A split-uid launcher supplies its matching ChildFs and directory owner. Raw taps see sensitive unredacted controls, including remote MCP configuration. Never log them.

## Testing

`keel-claude-probe --version` prints the installed adapter package version without running the probe. The snapshot reports the engine version.

`/testing` exports the synthetic conformance factory, scenarios and replay dialect. The tests also replay a scrubbed plain turn captured from the pinned binary with a loopback fake provider. Run `keel-claude-probe --cache <cacheRoot> --isolation --limits` to compare the offline probe against contract.json. The probe puts the engine into each offered mode, waits for its report, checks that `bypassPermissions` is refused without the launch flag, lets a policy deny and allow an in-process tool, checks that a mode chosen while a plan waits for approval holds for the next tool of that answer, and checks that a policy may answer a scheduled prompt, a web search, a page of a trusted and of another site and a web socket. It also checks that a strict safety check carries the field by which the SDK adapter knows it. `--snapshot` prints a candidate snapshot. `--candidate <bin>` executes a trusted alternative in a throwaway home.

The recorder stays in the source checkout. Run `node --conditions=keel-source packages/agent-claude-cli/test/record.ts plain_turn <cacheRoot>` from the workspace. It also supports `inproc_tool` and `observation`, which prints the content of `test/observation.json`. Pass `--candidate <bin>` in place of the cache to use another copy of the binary. Review the projected JSON before saving a new fixture.

## Lessons

The initialize response precedes the first prompt. The system init frame follows it. Waiting for the latter before accepting a prompt would deadlock startup.

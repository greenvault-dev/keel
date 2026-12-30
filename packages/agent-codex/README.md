# @keel-kit/agent-codex

## Purpose

Drive one Codex app-server process per thread over experimental JSON-RPC. A synchronous session exposes its eventual thread ID and a typed RPC client. This pin supports macOS arm64 and Linux arm64 and x64.

## Install

Install `@keel-kit/agent-codex` with its declared peers, including `@keel-kit/proc` for the Node spawner. During provisioning run `await ensureEngine({ cacheRoot })` and check its Result. Starts verify the cached files against the pin and never search PATH.

## API

With a provisioned default cache, this example uses an isolated home and a local synthetic Responses endpoint. No account is needed.

```js
import { probeContract } from "@keel-kit/agent-codex/probe";
const report = await probeContract();
console.log(report.version, report.sections.measurements);
```

For application sessions pass `nodeSpawner` from `@keel-kit/agent-stdio/node` to `createCodexBackend({ spawner: nodeSpawner, cacheRoot, env })`. Start with the shared StartSpec and BackendDeps. Keep a single backend instance per home. A successful send can be pending during initialization. Await its settlement. A second send during an active turn steers it. A `configure` between turns takes effect once the engine confirms it. During a turn the change is `pending` and applies from the next one. Use `session.rpc.call("model/list", {})` for model discovery. Call `await session.stop()` when finished.

### Modes

A session offers Codex's own modes in `offers.modes`, the strictest first, and `settings.mode` is the current one.

| Token | Approval | Sandbox | Collaboration mode |
| --- | --- | --- | --- |
| `plan` | on-request | read-only | plan |
| `read-only` | on-request | read-only | default |
| `auto` | on-request | workspace-write | default |
| `full-access` | never | full access | default |
| `custom` | any other combination | | |

- **Start.** With `settings.mode` in the spec a session starts in that mode. Without one the person's own Codex settings decide, and a resumed or forked thread keeps what the engine restores. With an empty configuration that is `read-only`. A model, effort or mode the engine does not take ends the start with `spec_rejected` and a message that says why, so a session manager can start again without it. A thread or a configuration that names a model outside `models` starts with the first of them.
- **Without checks.** `full-access` is offered only with `unrestricted: true`. Without the option a session that would run with full access goes to `auto` and emits one `mode_not_offered` notice, whether the spec, the person's settings or a later report of the engine names it. When `/` is one of the person's writable roots it goes to `read-only` instead, because `auto` would still write anywhere. A session that can be moved to neither ends. All of this also holds for full access with approval `on-request`, because the engine then runs shell commands outside a sandbox without a request. Only approval `untrusted` with full access stays, because the engine then asks. That pair comes from another client on the same thread, not from a configuration.
- **Custom.** `custom` can be read, not chosen. In a StartSpec it means the same as no mode.
- **Changes elsewhere.** A change of mode, model or effort that the engine reports arrives as a `settings` event.
- **Workspace settings.** Extra writable roots, network access and another approval reviewer still read as `auto`, and a change of model or effort leaves them alone. Choosing `auto` from another mode uses Codex's workspace profile, which has no network access but keeps the person's own writable roots. When `/` is one of them nothing lies outside the workspace, so the mode reads as `custom`, also after choosing `auto`.

### Tools of connected servers

Codex asks before it runs such a tool in every mode except `full-access`. The question arrives as a permission request of family `mcp` with the tool's own name, its server and its input, and the tool's item uses the same name and input. The input leaves out the engine's own bookkeeping fields. A question about a command or a file names that command or file. A tool that its server marks with `readOnlyHint` runs without a question. `serveInprocTools` in mcp-kit sets that mark for tools of family `read` and `search`, but not for one with `askFirst`, so that one asks. Other questions a server asks through MCP elicitation are answered with an error.

Such a request offers `allow_once` and `deny` only. The engine would keep an approval for the session after a change to a stricter mode, and its cancel differs from a deny only in how the tool's end reads.

When a turn ends, each tool item the engine gave no end ends `cancelled` before `turn_ended`, with `lost: true` unless its question was withdrawn, `denied` if the person denied it and `failed` if the turn failed. The exception is a shell command that a completed turn leaves running in the background: its item stays open until the engine reports its end.

Codex decides about some calls by itself, so not every call reaches the host as a permission request and `hostPolicy` is absent. A chat on Codex therefore uses Codex's modes, not modes made by the host.

## Seams

Supply a Spawner and optionally a complete environment. `resolveHome(env)` resolves CODEX_HOME then HOME. History uses the backend's `env` and a session uses the spec's `env`, and both must name the same home. The session manager asks the history before it resumes a chat whose first turn did not complete. If the history looks in another home, it answers `not_found` and the chat starts over without its first message. Codex stores a thread with its first turn. Until then `readHistory` answers `not_found` and the thread cannot be resumed. Strict MCP starts require a clean configuration, check the effective server names, and support HTTP and stdio. Serve in-process tools with mcp-kit. Unsupported isolation is rejected. Approvals and sandbox come from the person's Codex settings unless the spec names a mode. Only the decisions in `request.offered` can be used. Treat rawTap frames as sensitive.

## Testing

`keel-codex-probe --version` prints the installed adapter package version without running the probe. The snapshot reports the engine version.

`keel-codex-probe --cache <dir> --snapshot` prints the offline observation. A trusted candidate binary can be passed explicitly with `--candidate`. Run in disposable storage. The probe leaves its isolated home there. For a pin update, generate the experimental JSON schema with the candidate, run `node generate.mjs <schema-file>` from the package checkout and format the output. Review the projected schema, generated methods, risk table, updated captures, snapshot and artifact hashes together. Tests use the shared backend contract and replay projected frames.

## Lessons

Codex merges inherited MCP entries with overrides. Fail a restrictive start if inherited entries are present. A token usage notification is cumulative, so the fold counts only the turn’s share. Async question metadata uses item and ordinal keys, which keep identical titles separate. A workspace-write sandbox set as a policy is lost when the thread is resumed, and the configured sandbox takes its place. The adapter sets permission profiles, which the engine restores.

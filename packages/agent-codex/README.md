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

For application sessions pass `nodeSpawner` from `@keel-kit/agent-stdio/node` to `createCodexBackend({ spawner: nodeSpawner, cacheRoot, env })`. Start with the shared StartSpec and BackendDeps. Keep a single backend instance per home. A successful send can be pending during initialization. Await its settlement. A second send during an active turn steers it. After `configure`, watch for the pending setting to apply on the next turn. Use `session.rpc.call("model/list", {})` for model discovery. Call `await session.stop()` when finished.

## Seams

Supply a Spawner and optionally a complete environment. `resolveHome(env)` resolves CODEX_HOME then HOME. History uses the backend environment, so configure it consistently with the session. Strict MCP starts require a clean configuration, check the effective server names, and support HTTP and stdio. Serve in-process tools with mcp-kit. Unsupported isolation is rejected. The default engine sandbox is read-only with on-request approvals. Only the decisions in `request.offered` can be used. Treat rawTap frames as sensitive.

## Testing

`keel-codex-probe --version` prints the installed adapter package version without running the probe. The snapshot reports the engine version.

`keel-codex-probe --cache <dir> --snapshot` prints the offline observation. A trusted candidate binary can be passed explicitly with `--candidate`. Run in disposable storage. The probe leaves its isolated home there. For a pin update, generate the experimental JSON schema with the candidate, run `node generate.mjs <schema-file>` from the package checkout and format the output. Review the projected schema, generated methods, risk table, updated captures, snapshot and artifact hashes together. Tests use the shared backend contract and replay projected frames.

## Lessons

Codex merges inherited MCP entries with overrides. Fail a restrictive start if inherited entries are present. A token usage notification is cumulative, so the fold counts only the turn’s share. Async question metadata uses item and ordinal keys, which keep identical titles separate.

# @keel-kit/agent-conformance

## Purpose

Record a CLI conversation for deterministic replay, run the shared backend contract and review what changed when updating a CLI pin. This Node package belongs in the backend's development dependencies.

## Install

Install `@keel-kit/agent-conformance` with its declared peers. Use `@keel-kit/contract-kit/vitest` for Vitest or the contract-kit Node test adapter for the Node test runner.

## API

```ts
import { describeBackendConformance, scriptedBackendFactory } from "@keel-kit/agent-conformance";
import { vitestApi } from "@keel-kit/contract-kit/vitest";

describeBackendConformance(() => scriptedBackendFactory(), vitestApi);
```

Replace the scripted factory with a factory for your backend. Each role gets its own backend, start spec and clock. The root also exports `checkEventInvariants`, `backendContract`, `CONFORMANCE_ROLES`, `createScriptedBackend`, `fakeClock`, `createReplayChild` and `createReplaySpawner`.

Call `recordSession({ child, clock, scrubbers: [scrub.dropInit(), scrub.dropFields(["meta", "local"]), scrub.homeDir(home), scrub.secrets(values)] })` before writing to the child. The recorder observes stdin writes and complete stdout JSON lines, buffers stderr through line breaks and flushes it at exit. Malformed or unfinished JSON lines are ignored. Call `stop()` to restore the original writer early. Inspect `lines()` before saving, and discard recordings with `truncated()` true. The default input limit is 8 MiB, configurable with `maxBytes`. Use one recorder per child.

`keel-agent-snapshot --version` prints the installed package version without reading or updating a snapshot.

The root and `./snapshot` expose the snapshot schema, structured diff and `checkSnapshot({ file, live, env })`. Run `keel-agent-snapshot committed.json live.json` for exit 0 on match, 1 on drift and 2 on missing input or tooling error. Set `KEEL_SNAPSHOT_UPDATE=1` locally after review. CI refuses writes.

## Seams

The child and recorded lines come from agent-stdio. Logging owns redaction. A custom scrubber accepts a line and returns a replacement or null. No files are recorded automatically.

## Testing

Run `pnpm exec vitest run packages/agent-conformance packages/agent-contract/test/invariants.test.ts packages/agent-contract/test/mutants.test.ts` from the workspace. The backend owner keeps the individual invariant and role mutations. Here each role additionally receives an invalid event stream through the public entry.

## Lessons

A recording may contain sensitive text outside credentials. Scrub before sharing, inspect the final fixture manually and preserve the ordering of writes and replies. A replay tests the recorded wire format only.

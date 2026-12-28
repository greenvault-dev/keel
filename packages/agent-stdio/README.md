# @keel-kit/agent-stdio

## Purpose

Run a command behind a small process interface, exchange newline-delimited JSON and correlate replies for one child generation. The root works without Node. The Node adapter targets POSIX process groups.

## Install

```sh
pnpm add --save-exact @keel-kit/agent-stdio@<version>
```

Install compatible peers from the same toolkit release. The root uses agent-contract, base, result, log and Zod 4. Add proc for `/node` and contract-kit for `/testing`.

## API

```ts
import { buildChildEnv, readJsonLines, writeJsonLine } from "@keel-kit/agent-stdio";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";

const child = await nodeSpawner.spawn({
  command, args, cwd, env: buildChildEnv({ from: process.env, pass: ["PATH"] }),
});
const cancel = readJsonLines(child.stdout, onMessage, onMalformed);
child.stderr.onData(onDiagnostic);
child.onGone(onPipeFailure);
child.onExit(cancel);
writeJsonLine(child.stdin, message);
```

Only complete lines are read. Blank lines are ignored and cancellation drops the partial tail. A false write can mean backpressure, so never retry the same line blindly. Bound diagnostics with `tailBuffer(bytes)`. Pass credentials on `extraFds` numbered from 3. Each descriptor gets its data and EOF. Environment entries are selected by `pass`, overwritten by `set`, then removed by `drop`.

Create one `createCorrelator({ clock, ids })` per child. Keep each `open(timeoutMs)` key beside its wire id and use that key for `resolve` or `fail`. Every open gets a fresh opaque key. A stale key returns false even after a timeout and reuse of the same wire id. Two simultaneous opens with one wire id throw. If the remote peer replies only with an id, use unique wire ids for the entire generation so a late reply cannot be mistaken for a new one. Call `closeAll` on exit and use `toSettled` to translate the result. Use `stopChild` for TERM with a grace period and group escalation.

## Seams

`wrapSpawner` awaits a rewritten request before launch. `nodeChildFs` reads locally. `spawnerChildFs` runs a Node probe through the supplied spawner when reads must use the child identity. The wrapper must make the executable and working directory accessible. Missing text files give undefined. Other read errors reject with the system's error code. Use `linkedConfigDirs({ root, sessionsStore, home, link })` from the Node subpath to create a disposable config directory with one link to the persistent store. Call its fresh directory’s `remove()` only after stopping the child.

## Testing

`/testing` exports `spawnerContract` and `describeSpawnerConformance(make, api)` for real Node spawners. Use `createReplaySpawner(request => ({ lines, dialect }))` or `createReplayChild` from `/testing/spawner` for protocol fixtures. Each `out` value waits for a client write. The dialect matches it and remembers ids for remapping subsequent `in` values. Record stderr as text and exit as a code and optional signal.

## Lessons

Keep generation keys with the process that wrote a request. A restarted engine may reuse wire ids. Stopping only the group leader can leave descendants holding output pipes open.

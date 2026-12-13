# @keel-kit/test-gate

## Purpose

Runs a repository's full test command under a machine lock shared by every clone and worktree of that repository, or one machine-wide lock. It sizes Vitest workers from idle cores, keeps Vitest's temp files out of the system temp folder and `node_modules`, and starts the command through proc's process-group spawn, so a killed wrapper's child is stopped too.

## Install

```sh
pnpm add @keel-kit/test-gate
```

Peers: `@keel-kit/proc`, `@keel-kit/file-lock`, `@keel-kit/base` and `@keel-kit/log`; `vitest` for `./vitest` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/test-gate` | node | GATE_ENV, poolKey, gateLockPath, runGated, WorkerInputs, pickWorkers |
| `@keel-kit/test-gate/vitest` | node | resolveWorkers, ciTimeouts, useSweptTmp, tempDir, gateDefaults |
| bin `keel-test-gate` | node | `keel-test-gate [--pool <name> | --pool global] -- <command> [args...]` |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

None owned. spawn (proc's `SpawnGroup`), env, paths, Logger, the cpu count and the load average are passed in.

## Testing

Table tests cover pickWorkers, poolKey, ciTimeouts and resolveWorkers. useSweptTmp is tested for idempotence, a location outside the repository and a path short enough for a unix socket. The lock is file-lock's and is covered by its contract.

## Lessons

- A static worker fraction ignores load; size from idle cores instead.

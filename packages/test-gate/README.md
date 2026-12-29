# @keel-kit/test-gate

## Purpose

Runs a repository's full test command under a machine lock shared by every clone and worktree of that
repository, a named lock, or one machine-wide lock. The command starts through proc's process-group spawn
with `KEEL_TEST_GATE=1`, the lock records its pid, and the terminal's signals are forwarded to its group.
`./vitest` sizes Vitest workers from idle cores, gives CI longer timeouts and moves Vitest's temp files to
one swept, private folder outside the repository.

## Install

```sh
pnpm add -D @keel-kit/test-gate
```

Peers: `@keel-kit/proc`, `@keel-kit/file-lock`, `@keel-kit/base` and `@keel-kit/log`; `vitest` for `./vitest`
only.

Pin exact versions in applications. Available once keel's packages are published.

```jsonc
// package.json
{ "scripts": { "test": "keel-test-gate -- vitest run" } }
```

```ts
// vitest.config.ts
import { gateDefaults, useSweptTmp } from "@keel-kit/test-gate/vitest";
import { defineConfig } from "vitest/config";

useSweptTmp(); // before Vitest builds its projects
export default defineConfig({ test: { ...gateDefaults() } });
```

`pnpm run test -- src/foo` reaches Vitest as `vitest run src/foo`.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/test-gate` | node | GATE_ENV, poolKey, PoolKeyOptions, gateLockPath, runGated, RunGatedDeps, KillGroup, GATE_SIGNALS, GateSignal, GATE_GRACE_MS, WorkerInputs, pickWorkers |
| `@keel-kit/test-gate/vitest` | node | resolveWorkers, ResolveWorkersOptions, ciTimeouts, CI_TIMEOUT_MS, LOCAL_TIMEOUT_MS, useSweptTmp, SweptTmpOptions, TMP_MAX_AGE_MS, TMP_DIR_MAX_BYTES, tempDir, TestFinished, gateDefaults |
| bin `keel-test-gate` | node | `keel-test-gate [--pool <name> \| --pool global] [--keep-dashes] [--] <command> [args...]` |

`keel-test-gate --version` prints the installed package version without acquiring a lock. A flag after the command, as in `keel-test-gate -- node --version`, goes to that command.

**The bin.** Its own options run up to the first `--` or the first argument that is not an option; every
standalone `--` after that is dropped, because a package manager forwards one literally. A command that
needs a literal `--` (`git diff -- path`, `node script.js -- --flag`) takes `--keep-dashes`, which passes
the command's arguments on as written: `keel-test-gate --keep-dashes -- git diff -- src`. A `--` that a package manager forwards then reaches the command too. Without `--keep-dashes`, `keel-test-gate -- node -e ... -- --flag` hands node `--flag` as node's own option. `--pool <name>`
takes a named lock (letters, digits, `.`, `-`, `_`, at most 64 characters), `--pool global` the machine-wide
one. Exit codes: the command's own; 128 + n when it ended by signal n or the gate received signal n; 127 when
the command cannot start; 2 for a usage error or a fault of the gate. A command that handles a forwarded
signal and exits with a code of its own still gives 128 + n, so an interrupted run never reads as a pass;
the gate prints the command's own code on stderr (`the command exited with 9 after SIGINT; exiting with 130`).

- **Pool.** `await poolKey(cwd)` is the `origin` remote as git resolves it (`insteadOf` applied), written
  `host/owner/repo` (lower case, no credentials, port, scheme or `.git`, so the SSH and HTTPS forms agree). A
  remote on this machine, given as a path or a `file://` URL, is followed to that repository's own origin,
  so a clone of a clone keys like the first clone; a chain that ends without a network remote gives the real
  path of its last repository's git common dir. Without a remote it is the real path of the checkout's git
  common dir, shared by its worktrees; outside git, the real path of cwd, so outside git a run from a
  subfolder takes a different lock than one from the project's root: start the gate from the same folder,
  or name the pool (`--pool <name>`). git runs through proc's Exec,
  without the variables that would point it at another repository (`GIT_DIR` and the like).
- **Lock.** `gateLockPath(paths, pool)` is `<state>/test-gate/<keySegment(pool)>.lock`: file-lock in pid
  mode, labelled `<command line> in <cwd>`, never with the remote URL. The label is one line with no URL and
  no secret: line breaks become `; `, a URL becomes `[url]`, and the value of an argument named like a secret
  (`--token=...`, `--password ...`, `API_KEY=...`) or shaped like a known credential becomes `[redacted]`.
  Semicolons that end a URL's word stay: `curl https://api.example.com; sleep 1` reads `curl [url]; sleep 1`.
  The command line is cut at 120 characters. Waiting gates get the lock in the order they arrived; one that was
  killed while waiting is skipped after about 10 seconds. A waiting gate prints the holder and
  the lock's path, and how long it waited once it has the lock. The file name is the pool key made safe
  for a file name (base's `keySegment`): `github.com_2fowner_2frepo.lock` for a remote, and for a long
  local path its first 64 characters escaped plus a hash. To match a lock to a checkout, read the file:
  its record names the holder's pid, the command line and the cwd.
- **Where files live.** The bin takes `keelPaths` from `@keel-kit/base/paths`. `<state>` is `$KEEL_STATE_HOME`, else
  `$XDG_STATE_HOME/keel`, else `~/.local/state/keel`; locks are in `<state>/test-gate/`. `<cache>` is
  `$KEEL_CACHE_HOME`, else `$XDG_CACHE_HOME/keel`, else `~/.cache/keel`; useSweptTmp's folder is
  `<cache>/test-gate/tmp` unless it is too long (see Temp folders). Set those variables to move them, for
  example outside `$HOME`; every gate that should share a lock must see the same `<state>`. Each must be an
  absolute path: a relative or empty one is ignored, as XDG says, and the gate says so on stderr
  (`ignoring KEEL_STATE_HOME=rel-state, which is not an absolute path; the lock goes under ...`); useSweptTmp
  logs `test_gate_path_ignored` for the cache variables.
- **Nested runs.** With `KEEL_TEST_GATE=1` in the environment the command runs at once, without the lock: a
  gated script that calls another gated script does not wait on itself.
- **A lock it cannot use** (an unwritable state folder, for example) is reported on stderr, with the errno
  from base or file-lock, and the command runs ungated, without `KEEL_TEST_GATE`. So does a pool poolKey
  cannot work out.
- **Signals.** The command leads its own session, so the terminal's Ctrl-C, Ctrl-\ and hang-up reach only
  the gate. The gate forwards SIGINT, SIGTERM, SIGHUP and SIGQUIT to the command's group. A group still
  running `GATE_GRACE_MS` (5 s) after the forwarded signal gets TERM, and KILL after one more
  `GATE_GRACE_MS`, so a command that ignores the signal stops after about 10 s; a second signal sends KILL
  at once. A signal while waiting for the lock ends the wait. When the command
  exits, whatever it left running in its group is stopped before the lock is given back.
- **Ctrl-Z.** Job-control stops are not forwarded: Ctrl-Z stops the gate alone, and the command runs on,
  holding the lock, until the gate is resumed.
- **SIGKILL.** A SIGKILLed gate cannot stop anything. Its command keeps running and keeps the lock through
  the recorded child pid until it exits; the next gate then takes the lock.

**Workers.** `pickWorkers({ cpus, load1, gated })`: idle = cpus - round(load1). Gated: max(1, ⌊cpus/2⌋,
min(cpus - 1, idle)). Ungated: max(2, min(⌊cpus/2⌋, idle)). `resolveWorkers` applies it with the machine's
cpu count and load average unless `--maxWorkers` or `VITEST_MAX_WORKERS` sets the count, and returns
`undefined` then.

**Timeouts.** `ciTimeouts(env)` gives 15 s per test and hook when `CI` is set to anything but `""`, `0` or
`false`, and nothing locally.

**Temp folders.** `useSweptTmp({ dir?, maxAgeMs?, clock?, logger? })` points `TMPDIR`, `TMP` and `TEMP` at
`<cache>/test-gate/tmp` (0700), or at the per-user `<system temp>/ktg-<uid>` when the first is
longer than 60 bytes and the second is not; when both are longer it keeps the first and warns
(`test_gate_tmp_long`), since a socket below it may not fit. It removes the entries in which nothing changed for six hours,
judged by the newest change anywhere below the entry. Calling it again keeps the same folder; a relative
`dir` is taken from the working directory. A folder that is a symbolic link or belongs to another user is
refused with a warning, and the temp folder stays as it was. Neither default is per repository: every
checkout on the machine that calls useSweptTmp without `dir` shares one folder, and each run sweeps it of
entries idle for six hours. Pass `dir`, or set `KEEL_CACHE_HOME`, to keep a checkout's temp files apart.

`tempDir(prefix, ctx?)` makes a folder in the temp folder. Made in a test it is removed after that test;
made at a file's top level or in a beforeAll, after the file's last afterAll, also under `isolate: false`.
In a `test.concurrent` test pass the test's context (`tempDir(prefix, ctx)`): without it the folder stays
until the file ends, because Vitest cannot tell which running test is calling.

## Seams

None owned. Passed in to `runGated`: `spawn` (proc's `SpawnGroup`) with `killGroup` (proc's, the one way the
gate stops a group; a fake spawn needs a fake killGroup), `exec` (proc's `Exec`, for poolKey's git), `env`,
`cwd`, `paths`, `clock`, `logger`, `onSignal` (the gate's own signal subscription) and `stderr` (its
human-readable lines). `poolKey` takes `exec` as its options: `await poolKey(cwd, { exec })`. `resolveWorkers` takes `env`, `argv`, `cpus`, `load1` and
`logger`; `useSweptTmp` takes a `clock` for the age of its entries.

## Testing

Table tests cover pickWorkers, resolveWorkers, ciTimeouts, gateDefaults, the bin's arguments, remote URL
normalisation (credentials, malformed escapes) and the default temp folder choice. poolKey runs once
against proc's fake Exec and otherwise against real scratch repositories, built once per file: SSH and
HTTPS origins, an `insteadOf` shorthand, a worktree and its main checkout, clones of a repository on the
machine, a clone of a clone, two repositories that are each other's origin. runGated runs real commands
under a real lock: exit codes, the recorded child pid, the default pool, waiting, the nested case, an
unusable lock folder and lock, signals before and after the lock is taken, forwarding to every group member,
escalation, and a group member left behind; one case drives a fake command through the spawn and killGroup
seams. tempDir is checked in tests, hooks, concurrent tests and at a file's top level. The lock's own rules
(a SIGKILLed holder's child keeps it, a restarted pid with a new instance reclaims it) are file-lock's
contract.

## Lessons

- A static worker fraction ignores load; size from idle cores instead. A gated run never drops below half
  the cores, because a queued gate starts while the one-minute load still counts the gate before it.
- A package manager forwards a literal `--`; a wrapper that passes it on turns the user's filter into a
  positional argument after the end of options, and the filter is silently ignored.
- A command started in its own process group no longer receives the terminal's Ctrl-C or Ctrl-\. The
  wrapper forwards them, or the command outlives the wrapper.
- A shared temp folder with a fixed name can be planted by another user; name it per user and refuse a
  link or a folder someone else owns.
- In concurrent tests, a cleanup hook bound to "the current test" fires when whichever test is current
  ends; bind it to the caller's own context.
- Record the child's pid in the lock: a wrapper killed with SIGKILL leaves its command running, and the lock
  must stay held until that command ends.
- A gate inside a gate must not take the lock again, or it waits for itself forever.
- Never derive a lock name, label or log line from a remote URL as written: it can carry credentials.
- Keep test temp folders short and outside the repository: unix socket paths are limited to about 104 bytes,
  and Node refuses to strip types from files under `node_modules`.

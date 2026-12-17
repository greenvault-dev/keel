# @keel-kit/proc

## Purpose

The one owner of process ownership. It starts child processes in their own process group and guarantees they stop: claims on processes, resources, locks and directories are recorded, torn down on stop, on the owner's death, on an idle TTL or after the owning CLI was killed, and resources that another session still holds or that were adopted are never stopped. It also holds bounded command runs, device leases and the services of a launch file.

Every child proc starts leads a new process group, so the child and everything it starts are stopped as one, unless a descendant moves itself into a group or session of its own (a `detached` spawn, `setsid`, a daemon that double-forks): that one is outside the group and is not stopped with it. Secrets reach a child on extra file descriptors, never in its arguments or environment: `spawnGroup` passes exactly the `env` it is given, and `startService` passes only the caller's base variables (PATH, HOME, locale) unless told otherwise. POSIX only.

## Install

```sh
pnpm add @keel-kit/proc @keel-kit/base @keel-kit/result @keel-kit/log @keel-kit/drive @keel-kit/file-lock @keel-kit/file-store zod
pnpm add -D @keel-kit/contract-kit   # only for the contracts in @keel-kit/proc/testing
```

Every `@keel-kit` package in the line is a peer: drive provides `TeardownReport`, the type every cleanup returns; file-lock holds the session and lease locks; file-store writes the 0600 session, holder and lease records. A Logger comes from `@keel-kit/log` (`noopLogger` is the default); its pino adapter, `@keel-kit/log/pino`, needs `pino` installed as well. pnpm installs missing peers, but code imports only what its own package.json lists, so add each one there as the line above does (the example below imports `@keel-kit/drive`). Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

## Start a dev server and make sure it stops

```ts
import { notStopped } from "@keel-kit/drive";
import { createStopperRegistry, inProcessOwner, nodeTeardownDeps } from "@keel-kit/proc";
import { readLaunchConfig, startService } from "@keel-kit/proc/service";

// No resource types, and the record lives only in this process, so there is nothing to save.
const owner = inProcessOwner(
  nodeTeardownDeps({ stoppers: createStopperRegistry([]), saveRecord: async () => {} }),
);
try {
  const cfg = readLaunchConfig(process.cwd(), "web");             // .claude/launch.json, entry "web"
  if (!cfg.ok) throw new Error(cfg.error.message);
  const svc = await startService(cfg.value, owner, { timeoutMs: 30_000 });
  if (!svc.ok) {
    const tail = svc.error.kind === "server_exited" || svc.error.kind === "server_not_up" ? svc.error.tail : [];
    throw new Error([svc.error.message, ...tail].join("\n"));        // e.g. "web exited before it answered (exit code 1)"
  }
  console.log(`up at ${svc.value.url}`);
  // ... use the server ...
} finally {
  const report = await owner.cleanup();                            // stops the server's whole group
  const left = notStopped(report);                                 // failed or kept items
  if (left.length > 0) console.error("not stopped:", left);
}
```

The in-process owner covers what this process lives to clean up; if it is killed, the server's group leader stops the server when this process ends. A session that must outlive one call, or survive a SIGKILL of its CLI, uses the `Supervisor` instead; pass it `ownerPid: process.pid` when the session should end with the calling program (see the process table below for the default owner).

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/proc` | node | Proc, parsePs, findOwnerPid, readProcs, Exec, spawnGroup, killGroup, runBounded, boundedExec, ProcFailures; Claim, OwnedRecord, argvSig, processClaim, claimRunning, Stopper, createStopperRegistry, createHolders, teardownPlan, executePlan, assertRemovableDir, findOrphans, watchdogVerdict, nodeTeardownDeps, inProcessOwner |
| `@keel-kit/proc/supervisor` | node | Supervisor, SupervisorDeps, LaunchSpec, SupervisorRequest, readSession, readSessions |
| `@keel-kit/proc/lease` | node | Lease, claimLease, currentLease, requireLease, commandLease, authorizeLease, releaseLease |
| `@keel-kit/proc/service` | node | LaunchConfig, readLaunchConfig, startService, freePort, portFree, scrapeLocalUrl, BASE_ENV_NAMES |
| `@keel-kit/proc/testing` | node | execContract, describeExecConformance, EXEC_CONTRACT_FIXTURES, stopperContract, describeStopperConformance, writeAutoPortLaunch, AUTO_PORT_SERVER |
| `@keel-kit/proc/testing/exec` | node | fakeExec, execKey |
| `@keel-kit/proc/testing/stopper` | node | fakeStopper |
| `@keel-kit/proc/testing/teardown` | node | recordingTeardownDeps, memoryHolders |

### Process table

```ts
interface Proc { pid: number; ppid: number; pgid: number; cmd: string }
const PS_ARGS: readonly string[];                 // ["-A", "-ww", "-o", "pid=,ppid=,pgid=,command="]
function parsePs(text: string): Proc[];           // headers, blank lines and junk are skipped
function readProcs(exec: Exec): Promise<Proc[]>;  // `ps ...PS_ARGS` through exec; [] when ps fails
interface OwnerOptions { readonly ownerNames?: readonly string[]; readonly transientNames?: readonly string[] }
function findOwnerPid(procs: readonly Proc[], selfPid: number, o?: OwnerOptions): number | undefined;
```

`findOwnerPid` walks up from `selfPid`'s parent and returns the first ancestor whose program (in its first two arguments) is an owner name, default `["claude"]`; failing that, the first ancestor that is not transient (default `npm`, `npx`, `pnpm`, `node`, and any shell running `-c`). It never returns `selfPid` or pid 1. Under a host program with an owner name, the owner is therefore that host, not the CLI or shell that called proc: a session started without `ownerPid` lives on after them until the host ends, its TTL runs out or `cleanup()` runs. Pass `ownerPid` (or `ownerNames`) to tie it to another process.

### Group spawn and kill

```ts
type StdioMode = "pipe" | "inherit" | "ignore" | number;   // a number is an open fd of this process
type StdioSpec = StdioMode | readonly [stdin: StdioMode, stdout: StdioMode, stderr: StdioMode];
interface ExtraFd { fd: number; data: string }              // fd >= 3
interface SpawnGroupOptions { cwd?: string; env: Record<string, string>; stdio?: StdioSpec; extraFds?: readonly ExtraFd[] }
interface ChildExit { readonly code: number | null; readonly signal: NodeJS.Signals | null }
type GroupSignal = "SIGTERM" | "SIGKILL" | "SIGINT" | "SIGHUP" | "SIGQUIT" | "SIGCONT";
interface Child {
  readonly pid: number; readonly pgid: number;              // pgid === pid
  readonly stdin: Writable | null; readonly stdout: Readable | null; readonly stderr: Readable | null;
  readonly exited: Promise<ChildExit>;                      // the leader's exit; never rejects
  exit(): ChildExit | undefined;
  signal(sig: GroupSignal): boolean;                        // the whole group; false when gone or not ours
  onError(cb: (e: Error) => void): Cancel;
}
function spawnGroup(cmd: string, args: string[], o: SpawnGroupOptions): Result<Child, ProcFailure>;
type SpawnGroup = typeof spawnGroup;

interface KillGroupOptions { graceMs: number; clock: Clock }
interface KillGroupOutcome { killed: boolean; escalated: boolean }
function killGroup(pgid: number, o: KillGroupOptions): Promise<KillGroupOutcome>;
function assertForeignGroup(pgid: number): void;            // the refusal killGroup applies first
function ownProcessGroup(): number | null;
const GROUP_POLL_MS: number; const KILL_WAIT_MS: number;
```

- `env` is the child's whole environment; nothing is inherited. stdio defaults to `"pipe"`.
- `exit()` is undefined until Node has reported the exit, a tick or more after the group is gone; await `exited` to know the exit (also after a teardown reported the process `stopped`).
- `spawn_failed` names why the program did not start, in the same words from `spawnGroup`, `runBounded`, `boundedExec`, `Supervisor.launch` and `startService`: `<cmd> could not start (ENOENT)` when no such program is found (on the child's `PATH` for a bare name), `(EACCES)` when the file found is not executable or is a directory. A `cwd` that is not a directory names that directory, not the program (Node reports both as ENOENT).
- Each extra fd is written and then closed, so the child reads the data and then EOF. An fd below 3, a fraction or a repeated fd is a bug and throws an `InvariantError`. A child that never reads its fd is not an error.
- `spawn_failed` carries the program only, never its arguments.
- `killGroup` sends TERM (and CONT, so a stopped group sees it), waits up to `graceMs`, then sends KILL and waits up to `KILL_WAIT_MS`. A group that is gone, or that this process may not signal, is left alone with `{ killed: false, escalated: false }`.
- `killGroup` throws an `InvariantError` before sending anything for a pgid that is not a whole number above 1, for the caller's own group, and for a group led by the caller or its parent.

### Bounded runs and Exec

Set `guardOwner: true` on `runBounded` to run through a persistent group leader. Loss of the parent IPC channel stops the group. With `streamOnly: true` the callback and tail receive lines while stdout and stderr stay empty.

```ts
interface RunBoundedOptions { timeoutMs: number; env: Record<string, string>; clock: Clock; cwd?: string;
  signal?: AbortSignal; onLine?: (line: string) => LineVerdict; graceMs?: number; tailLines?: number }
type LineVerdict = "continue" | "abort";
interface BoundedRun { code: number; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; tail: string[] }
function runBounded(cmd: string, args: string[], o: RunBoundedOptions): Promise<Result<BoundedRun, ProcFailure>>;

interface ExecOptions { timeoutMs?: number; env?: Record<string, string>; cwd?: string }
interface ExecOutput { code: number; stdout: string; stderr: string }
type Exec = (cmd: string, args: readonly string[], o?: ExecOptions) => Promise<ExecOutput>;
function boundedExec(deps: { clock: Clock; env: Record<string, string> }): Exec;
function exitCodeOf(exit: ChildExit): number;     // the code, or 128 plus the signal number
const EXEC_EXIT: { timedOut: 124; cannotStart: 127 };
const EXEC_DEFAULT_TIMEOUT_MS: number;            // 60_000
const DEFAULT_GRACE_MS: number;                   // 2000
const DEFAULT_TAIL_LINES: number;                 // 50
const DRAIN_MS: number;                           // 1000
```

- `runBounded` starts the command with stdin closed. The run ends when the child exits, the deadline passes (`timedOut`), the signal aborts or `onLine` answers `"abort"` (`aborted`). In every case the rest of the group is stopped before the promise settles, so nothing in the group is left behind. A descendant that started a group or session of its own (see Purpose) is not in it and keeps running.
- `onLine` sees every complete line of stdout and stderr in arrival order, without its line break; the tail keeps the last `tailLines` of them.
- A signal that was already aborted gives the `aborted` failure; a missing program gives `spawn_failed`. A line callback that throws is a bug: the group is stopped and the promise rejects with that error.
- `boundedExec` never rejects for an expected outcome. A deadline that passed is code 124 with the output so far, a program that cannot start is 127 with the reason on stderr, and a child ended by a signal is 128 plus its number. Each call's env is laid over `deps.env`.

### Failures

```ts
const ProcFailures: Failures<{ spawn_failed: { cmd: string }; port_in_use: { port: number };
  server_not_up: { tail: string[] }; server_exited: { tail: string[] }; lease_held: { holder: string; until: number };
  no_lease: {}; state_unreadable: {}; aborted: {}; session_exists: { session: string };
  bad_launch_config: { reason: LaunchConfigProblem } }>;
type ProcFailure = FailureOf<typeof ProcFailures>;
const LAUNCH_CONFIG_PROBLEMS: readonly ["missing", "malformed", "no_match", "ambiguous", "shell_command", "no_command"];
```

`lease_held.until` is epoch milliseconds; a caller that shows it formats it once.

### Claims and teardown

```ts
type Claim<T extends string> =
  | { kind: "process"; name: string; pid: number; pgid: number; argvSig: string }
  | { kind: "resource"; type: T; id: string; startedByUs: boolean }
  | { kind: "lock"; path: string; token: string }
  | { kind: "dir"; path: string; keepOnFailure: boolean };
interface OwnedRecord<T extends string> { session: string; ownerPid: number; startedAt: number; lastTouch: number;
  ttlMs: number; keep: boolean; claims: Claim<T>[] }
const DEFAULT_TTL_MS: number;                                         // 30 minutes
function argvSig(commandLine: string): string;                        // 16 hex of SHA-256 of the words
function processClaim(name, leader: { pid; pgid }, cmd, args): ProcessClaim;            // signed from the argv
function claimRunning(name, leader, procs: readonly Proc[], cmd, args): ProcessClaim;  // signed from ps

interface Stopper { stop(id: string): Promise<void>; isGone(id: string): Promise<boolean> }
function createStopperRegistry<T extends string>(types: readonly T[]): StopperRegistry<T>;   // { register, get }
function createHolders<T extends string>(stateDir: string, o?: { isAlive?; clock? }): Holders<T>;  // { add, drop, others }

type TeardownAction<T> =
  | { kind: "kill-group"; what: string; claim: ProcessClaim }
  | { kind: "stop-resource"; what: string; session: string; claim: ResourceClaim<T> }
  | { kind: "hand-over"; what: string; session: string; claim: ResourceClaim<T>; to: readonly string[] }
  | { kind: "release-lock"; what: string; claim: LockClaim }
  | { kind: "remove-dir"; what: string; claim: DirClaim }
  | { kind: "keep"; what: string; reason: string; session: string; claim: Claim<T> }
  | { kind: "already-gone"; what: string; claim: Claim<T> }
  | { kind: "unverified"; what: string; reason: string; claim: Claim<T> }
  | { kind: "save-record"; record: OwnedRecord<T> };
interface TeardownDeps<T> { stoppers; killGroup; releaseLock; removeDir; saveRecord; procs; holders?;
  graceMs; stepTimeoutMs; clock; logger }
function teardownPlan<T>(r: OwnedRecord<T>, live: { procs: Proc[]; otherHolders(t: T, id: string): string[] }): TeardownAction<T>[];
function executePlan<T>(plan: TeardownAction<T>[], deps: TeardownDeps<T>): Promise<TeardownReport>;
function findOrphans<T>(records: OwnedRecord<T>[], procs: Proc[]): TeardownAction<T>[];
function watchdogVerdict(i: { record?: OwnedRecord<string>; ownerAlive: boolean; now: number; unreadable: boolean }): "wait" | "teardown" | "exit";
function nodeTeardownDeps<T>(o: { stoppers; saveRecord; holders?; exec?; clock?; logger?; graceMs?; stepTimeoutMs? }): TeardownDeps<T>;
function inProcessOwner<T>(deps: TeardownDeps<T>, o?: { session?: string }): { claim(c: Claim<T>): void; cleanup(): Promise<TeardownReport> };
function assertRemovableDir(path: string): void;   // InvariantError for a directory a dir claim must never remove
```

- A process claim is stopped only while its pid runs the command line whose `argvSig` it recorded, and only as a group leader: a reused pid is `kept`, never signalled. When the leader is gone but members of its group still run (a shell that backgrounded a server and exited), the group is stopped: a group id cannot be reused while any member lives. Sign a claim with `claimRunning` right after the spawn (a shebang script shows its interpreter in ps), or with `processClaim` when the argv is known to stay as spawned. A program that retitles itself (`process.title`) no longer matches and is kept, never signalled: run such a program under a persistent leader (the supervisor's `launch`, or `startService`), whose argv never changes.
- A resource the session did not start (`startedByUs: false`) is `kept` as adopted. One that another live session still holds (a holder record under `<stateDir>/holders`) is handed over: `kept`, `held by <session>`. Dropping the last hold on a resource removes its folder under `holders/`. A session that joins a resource another session started claims it with `startedByUs: true`; whichever holder leaves last stops it.
- The plan runs processes, then resources, locks (file-lock's `releaseByToken`) and directories, and ends with `save-record`. A lock another token holds now is `kept`; one whose record could not be confirmed fails and stays for a retry. An empty process table means it could not be read: process claims are `unverified` and kept.
- `executePlan` bounds and catches every step: a failed step is reported, its claim stays in the saved record for a retry, and the next step runs. With `holders`, each resource step drops this session's hold and checks for other holders again just before a stop. A `dir` claim with `keepOnFailure` stays when an earlier step failed. `complete` is false only when a step failed, not when something still runs: a claim that was `kept` (adopted, handed over, a reused pid, or a process that retitled itself) still counts as complete, so a caller that must know everything stopped calls drive's `notStopped(report)`, which lists the failed and kept items.
- `assertRemovableDir` decides which directories a `dir` claim may remove. It checks the path as written and again with the links of its parent resolved (the claimed entry itself is removed, never followed), and refuses: a relative or unnormalized path or one with a trailing separator; the root or a child of it; a directory two levels below the root unless it lies in a temporary folder (`/usr/local`, `/opt/homebrew`, `/private/var`); the home directory, `os.tmpdir()`, `/tmp`, `/var/tmp`, `/dev/shm`, or an ancestor of any of them, under either spelling (`/private/tmp` on macOS is `/tmp`); and a direct child of the home directory (`~/Documents`). A folder inside a temporary folder, such as `join(tmpdir(), "my-run")`, is fine.
- `findOrphans` acts only on records that are not kept and whose owner is dead; with no process table it acts on none. `watchdogVerdict`: unreadable is `wait`, a missing record `exit`, a dead owner or an idle TTL `teardown`, a kept session `wait`.
- `TeardownItem.what` names the claim (`process <name>`, `<type> <id>`, `lock <path>`, `dir <path>`), never a command line or a token.
- `inProcessOwner` is the lighter owner for one-shots: the record lives in the calling process. Claims whose step failed stay for the next `cleanup()`.
- A `dir` claim that teardown would refuse (see `assertRemovableDir`) is refused when it is claimed: `inProcessOwner().claim` throws an InvariantError and `Supervisor.claim` rejects with an `invalid` SupervisorError. So is a `resource` claim of a type with no stopper in the registry, which teardown could never stop.

### Supervisor (`./supervisor`)

```ts
interface SupervisorDeps<T> { types: readonly T[]; module?: string | URL; ownerPid?: number; exec?: Exec;
  env?: Record<string, string>; tickMs?: number; graceMs?: number; startTimeoutMs?: number; clock?: Clock }
interface LaunchSpec { name: string; cmd: string; args: readonly string[]; cwd?: string; env: Record<string, string>; logFile?: string }
type SupervisorRequest = { op: "launch"; launch } | { op: "claim"; claim } | { op: "touch" } | { op: "hold"; type; resource }
  | { op: "disarm" } | { op: "cleanup" } | { op: "status" } | { op: "call"; name: string; args?: Json };
class Supervisor<T extends string> {
  static start<T>(o: { session: string; stateDir: string; ttlMs?: number; keep?: boolean; deps: SupervisorDeps<T> }): Promise<Result<Supervisor<T>, ProcFailure>>;
  static adopt<T>(session: string, stateDir: string): Promise<Supervisor<T> | undefined>;
  readonly session: string; readonly stateDir: string; readonly pid: number;
  launch(l: LaunchSpec): Promise<Result<{ pid: number; logFile: string; logOffset: number }, ProcFailure>>;
  claim(c: Claim<T>): Promise<void>; touch(): Promise<void>; holdArgv(t: T, id: string): Promise<void>;
  request(r: SupervisorRequest): Promise<Json>; disarm(): Promise<void>; cleanup(): Promise<TeardownReport>;
  detach(): void; onSignals(o?: { exit?: (code: number) => void; signals?: readonly ReleaseSignal[] }): Cancel;
}
function readSession(stateDir: string, session: string): SessionFile<string> | undefined | "unreadable";
function readSessions(stateDir: string): { sessions: SessionFile<string>[]; unreadable: string[] };
```

- `start` spawns a detached supervisor in a session of its own, with the calling process's environment unless `deps.env` is given (it runs proc and `deps.module`, never a launched command; each launch gets only its own `env`). It holds the session's file-lock for its whole life, writes `<stateDir>/sessions/<segment>.json` (0600, under 0700), where `<segment>` is base's `keySegment(session)`: `b` stays `b.json`, while upper case and `_` are escaped, so `B` is `_42.json`. Its output goes to `<segment>.log`, and each launch's to `<segment>.logs/<name>.log` unless `logFile` is given; proc never removes these logs. and answers on a 0600 unix socket. When `<stateDir>/sessions/<hash>.sock` would pass the 103-byte socket path limit, the socket goes to `/tmp/keel-<uid>/<hash>.sock`, a directory that must be this user's own (base's `ensurePrivateDir` refuses a link or another user's folder and narrows it to 0700). The session name is a plain name (base's `isPlainName`): 1 to 64 letters, digits, `.`, `-` and `_`, starting with a letter or digit. An `ownerPid` that is not running is a bug (InvariantError), since the session would end at its first tick; so are a session name that is not plain, a `ttlMs`, `tickMs` or `startTimeoutMs` that is not a positive number and a negative `graceMs`, each named in the error. `session_exists` when a live supervisor has the name; the claims of a dead one carry over to the new session. `state_unreadable` when the session file cannot be read: proc never guesses at what a damaged record owned, so the name stays blocked until the file is repaired or removed by hand once nothing of that session runs.
- The starting call's connection is armed: if it closes before `disarm()` (the CLI was killed), the supervisor tears the session down at once. After `disarm()` the session lives until `cleanup()`, its owner's death or the idle TTL (checked every `tickMs`), unless `keep`. Every request except `status` and `cleanup` refreshes the TTL. TERM, INT or HUP sent to the supervisor tear the session down too. A restarted session holds the resources of the dead supervisor whose claims it took over.
- Each `launch` runs its command under a persistent group leader, claimed before the command runs. Its output is appended to the log file; `logOffset` is where this launch's output begins, since launches of one name share a log. `spawn_failed` when the command or its log file cannot be opened, `aborted` when the session is shutting down or its supervisor is gone. The leader outlives TERM until its command is gone, so the group id cannot pass to another process; if the supervisor vanishes without stopping it, the leader KILLs its group.
- `request` rejects with a SupervisorError of kind `invalid` for an op the supervisor does not take or a request whose fields are missing or of the wrong shape, as it does for an unknown handler name. `status` answers `{ session, ownerPid, startedAt, lastTouch, ttlMs, keep, claims, exited }`: `claims` names each claim, and `exited` maps the pid a `launch` returned to its command's `{ code, signal }` once it has exited.
- `holdArgv(t, id)` starts a holder whose argv ends in `hold <type> <id>`, so a tool reading the process table sees the resource held.
- The supervisor process imports `deps.module`, which may export `stoppers()` (its StopperRegistry), `handlers` (run by `request({ op: "call" })`) and a `logger`.
- `onSignals` gives a CLI the two-signal pattern: the first SIGINT, SIGTERM or SIGHUP runs `cleanup()` and exits 128 plus the signal number, a second one detaches at once while the supervisor finishes.

### Leases (`./lease`)

```ts
interface Lease { device: string; holder: string; reason: string; until: number; ownerPid?: number; external: boolean; startedAt: number }
function claimLease(o: { device; holder; minutes; reason; external?; ownerPid?; stateDir; clock; isAlive?; exec? }): Promise<Result<Lease, ProcFailure>>;
function currentLease(device: string, stateDir: string, o?: { clock?; isAlive? }): Promise<Lease | undefined>;
function requireLease(device: string, holder: string, stateDir: string, o?): Promise<Result<Lease, ProcFailure>>;
function releaseLease(l: Lease, stateDir: string, o?): Promise<Result<void, ProcFailure>>;
const LEASE_MUTEX_WAIT_MS: number;   // 500
const MAX_LEASE_MINUTES: number;     // a year
```

`commandLease(command, env, caller)` resolves a configured device alias and checks the caller before discovery. Use `authorizeLease({ lease, stateDir })` before each device operation to accept renewals and reject a different holder, owner process or lease generation. Both return drive failures without including device identifiers.

`leaseCaller(env)` resolves the calling session owner and logical holder. Set `bindOwner: true` on `claimLease` to require both to match on renewal and prevent changing an external lease into a local one.

A lease is `<stateDir>/leases/<device>.json` (0600), changed only under a short file-lock mutex (file-lock's `acquire`, given up after `LEASE_MUTEX_WAIT_MS` as `state_unreadable`). It is current until `until` and, unless external, while `ownerPid` lives; a lease that is not external and names no `ownerPid` is owned by the session owner (`findOwnerPid` over the process table, else the calling process), so a crashed holder frees the device. `claimLease` never overwrites another holder's current lease (`lease_held` with holder and until), renews its own (same `startedAt`), and leaves a file it cannot read alone (`state_unreadable`); `minutes` above `MAX_LEASE_MINUTES`, and an empty `device` or `holder`, are bugs (InvariantError). `requireLease` gives `state_unreadable` for a file it cannot read, never `no_lease`. `releaseLease` removes only the lease with the same holder and `startedAt`. A lease that has already ended or passed to another holder is no longer this holder's, so releasing it is `{ ok: true }` and removes nothing; only a file it cannot read or remove, or a mutex it cannot take, is `state_unreadable`.

### Services (`./service`)

```ts
interface LaunchConfig { name: string; cmd: string; args: string[]; cwd: string; env: Record<string, string>; port?: number; autoPort: boolean }
function readLaunchConfig(projectDir: string, name?: string): Result<LaunchConfig, ProcFailure>;
function startService(cfg: LaunchConfig, owner: Supervisor<string> | InProcessOwner<string>,
  o?: { readyPath?; timeoutMs?; env?; host?; logFile?; clock?; fetch? }): Promise<Result<{ url: string; exited(): boolean; tail(): string[] }, ProcFailure>>;
const LOCAL_BIND_HOSTS: readonly string[];        // 127.0.0.1, ::1, 0.0.0.0, ::
function portFree(port: number): Promise<boolean>; // bindable on every LOCAL_BIND_HOSTS address; 1..65535, else InvariantError
function freePort(host?: string): Promise<number>;
function scrapeLocalUrl(line: string): { host: string; port: number } | undefined;
const BASE_ENV_NAMES: readonly string[];          // the caller's variables a service gets by default
```

- `readLaunchConfig` takes the project directory absolute or relative to the working directory, and reads `.claude/launch.json` tolerantly (invalid entries skipped, unknown keys ignored), picks the entry by name or the only one, replaces `${workspaceFolder}` with the project directory, prefers `runtimeExecutable` with `runtimeArgs` over `program` (run as `node <program> <args>`), and refuses the shell `command` form: nothing is run through a shell.
- `startService` refuses a declared port that another server holds on any local address, IPv4 or IPv6, loopback or wildcard (`port_in_use`). With `autoPort` it passes a port free on all of them as `PORT` and in place of a literal `$PORT` in args and env values. The service is up when the port of the first local URL it prints, else the assigned or declared port, takes a connection (and `readyPath` answers below 500) while the service still runs; an exited service is `server_exited` whatever answers on its port. `server_exited` or `server_not_up` carry the output tail, and `server_exited`'s message names the exit code or signal when it is known; `spawn_failed` names the reason (the error code, such as ENOENT or EACCES, or a missing working directory). The `url` names the host of the local URL the service printed on that port; when it printed none, the loopback address that answered (`127.0.0.1` or `[::1]`), never `localhost`. A failed start does not stop what it started: a service that is `server_not_up` keeps running, claimed, until the owner's teardown, so a caller that retries calls the owner's `cleanup()` first (or uses a fresh owner) to avoid a second copy. The service runs under a persistent group leader, which the owner claims before the command starts, so the owner's teardown stops it even after it retitled itself or left children behind; under the in-process owner the leader also stops the group when the calling process ends. Under a supervisor the tail is read from this launch's part of the log only.
- The service's environment is `o.env`, else the caller's `BASE_ENV_NAMES` variables and `LC_*` (PATH, HOME, USER, LOGNAME, SHELL, TMPDIR, LANG, LANGUAGE, TERM, TZ), with `cfg.env` and `PORT` laid over it. The rest of the caller's environment, its credentials included, is not passed; give a service what it needs in the launch entry's `env` or in `o.env`.

## Seams

- **Exec** (`exec`): runs a command to completion. `boundedExec` is the real one; `fakeExec` at `./testing/exec` answers from fixtures keyed by the command line (`execKey`: the command and its arguments joined by single spaces), records every call with its merged env, and reports 124 for a fixture whose `durationMs` outlasts the deadline and 127 for a command line without a fixture. `execContract` holds both to one meaning; `EXEC_CONTRACT_FIXTURES` lets a fake run it.
- **Stopper** (`stopper`): stops one resource of a type. Each device package registers one per resource type. `stop(id)` resolves only once the resource is gone: a stopper that sends a signal and returns at once leaves teardown to report `failed: still running after stop`. `stopperContract` checks that a running resource is not gone, that `isGone` is true after stop, that a second stop resolves, that stopping an id that runs nothing resolves, and that stopping one resource leaves another running. `fakeStopper` at `./testing/stopper` passes it, records every stop, and can fail a stop or leave a resource running.
- SpawnGroup (`spawnGroup`'s type, for callers that take spawning as a dependency), TeardownDeps, the process-table supplier (`readProcs` over an Exec), Clock and Logger are passed in; `stateDir` is an argument. `./testing/teardown` has `recordingTeardownDeps` (every step recorded in order, chosen steps failing, an in-memory process table) and `memoryHolders`, for testing a teardown without starting anything. `writeAutoPortLaunch` in `./testing` writes a launch.json with one autoPort node server.

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeExecConformance, EXEC_CONTRACT_FIXTURES } from "@keel-kit/proc/testing";
import { fakeExec } from "@keel-kit/proc/testing/exec";

describeExecConformance(() => ({ exec: myExec }), vitestApi, { label: "myExec" });
describeExecConformance(() => ({ exec: fakeExec(EXEC_CONTRACT_FIXTURES) }), vitestApi, { label: "fakeExec" });
```

A real Exec under the contract needs `sh` and `sleep` on its environment's `PATH`.

```ts
import { describeStopperConformance } from "@keel-kit/proc/testing";
describeStopperConformance(async () => ({ stopper: simStopper, start: bootScratchSim, absentId: "none" }), vitestApi);
```

## Testing

Table tests cover parsePs, findOwnerPid, readProcs over fakeExec, teardownPlan, findOrphans and watchdogVerdict. Real child processes cover group spawn (its own group, exactly the env given, a missing cwd named as such, extra fds read to EOF with the data in neither argv nor env, a child that never reads its fd), group kill (TERM, escalation to KILL, a stopped group, hostile pgids refused before any signal, the caller's own and parent's groups checked inside a contained child), bounded runs (output, the exact tail, lines in arrival order, deadline, abort by signal and by line, a throwing line callback, and no group member left behind in any of these) and execContract for boundedExec and fakeExec (a variable set in the running process must not reach the command). Table tests cover teardownPlan (each claim kind, a reused pid, a gone leader whose group lives, an empty process table, the order), executePlan over recordingTeardownDeps (one failure among several, each kind of failed step, a lock held by another token kept and an unconfirmed one failed, keepOnFailure, a failed record save, a throwing step), dir claims refused when claimed (also under their real path, through a link, and for the temporary folders, `/usr/local` and a child of home), a resource claim without a stopper refused when claimed, the shared-resource handover (A boots, B adopts, A stops and keeps it for B, B stops and it shuts down), findOrphans (the actions and their target), watchdogVerdict, the lease rules (held, expired, stale owner with and without an explicit ownerPid, external holder with a dead recorded owner, two claims at once, a busy mutex, renewal, only one's own release, an unreadable file, out-of-range minutes, an empty device name), readLaunchConfig (a relative project directory), portFree's port range, the socket paths and the reply to a request the supervisor does not take. Real processes cover teardown (a shebang script claimed from ps, every member of a group, a group left behind by a leader that exited, a reused pid left running, the caller's own group refused while the next step runs, a real lock released by token), the supervisor (cleanup, a SIGKILLed starting call, disarm then the owner's death, adoption by name, a second session of one name refused, an owner that is not running refused, adopted and held resources kept, the holder argv, a launch whose log cannot be opened or whose cwd is missing, a ttlMs, tickMs, graceMs or session name it cannot take, unknown and malformed requests and a relative dir claim rejected, an exit reported under the launched pid, a dead supervisor's claims and holds taken over, the idle TTL refreshed by calls and ending an idle session, a kept session surviving its owner and TTL, TERM, INT and HUP, and onSignals' first and second signal) and services (autoPort, `$PORT` in args, readyPath, a service that binds another port, a port held on any local address, an early exit with its exit code or signal and a silent service with their tails, the answering address in the URL of a service that prints none, a service that retitles itself, two launches of one name under a supervisor, the default environment without the caller's other variables, a missing cwd, and a program that is missing or not executable reported in a script with nothing else to keep it alive). Group spawn and bounded runs name ENOENT and EACCES for a program by path and by name on PATH, and the holder store removes a resource's folder with its last hold. Every test stops exactly the groups it started and removes its scratch directories.

## Lessons

- Ownership is proven by port and token, never by a process name match.
- An unreadable state file means wait, not tear down.
- A group signal reaches only the processes in the group when it is sent. A TERM that lands while a shell is between fork and exec misses the new child, because pending signals do not cross a fork; KILL after the grace catches it. A second TERM is not sent: a process that handles TERM may read a second one as "stop now".
- `kill(-pgid, 0)` does not count zombies on macOS, so a group whose leader is an unreaped child reads as gone. That is what killGroup wants.
- Node gives a child that cannot start no pid, and reports the reason only on a later tick; `spawn_failed` is decided from the missing pid, and its reason is read from the file system as execvp searches.
- A process that awaits an answer on an unreferenced IPC channel can exit before the answer arrives (exit code 13 for a top-level await). `startService` keeps the leader's channel referenced until the leader reports whether the command started, and unreferences it after.
- Node has no call for the caller's own process group; proc reads `/proc/self/stat` on Linux and asks `ps` once elsewhere (about 4 ms, cached).
- A pid alone does not prove ownership: a process claim carries the argv signature, and a persistent group leader keeps the group's id from passing to another process while anything of it runs. The leader's argv never changes, so a program that sets `process.title` (as package runners and many dev servers do) is still stopped; claiming the program itself would leave it running.
- A port proves nothing either: a server on `0.0.0.0`, `::` or `::1` answers on `localhost` while `127.0.0.1` can still be bound. A port is free only when every local address can be bound, and a service that exited is never reported up.
- Ps shows what a process is now, not what was spawned: a shebang script shows its interpreter, and `sh -c "sleep 30"` shows `sleep 30` because the shell execs its last command. Claims are signed from ps right after the spawn.
- A shared resource is decided twice: the plan looks at the holders, and the stop looks again after dropping its own hold, so two sessions stopping at once neither both keep nor both skip it.
- A starting call's death is seen at once through its closed connection; an owner's death only at the next tick.
- A unix socket path is limited to 103 bytes on macOS; a deep state directory needs a short socket directory of its own.
- Node discards a child's piped output that nobody reads once the child exits, so a reader must attach before the first await. A child that calls `process.exit` right after writing to a pipe can lose that output on macOS, where pipe writes are asynchronous.

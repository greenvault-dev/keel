# Interaction drivers

This domain gives agents and products one way to drive a web browser, an iOS simulator, a physical iPhone and an Android device. It also covers stopping every process a run started. Four rules shape it. The pieces are split by job: `drive` holds the contract, `proc` owns processes, `browser` holds the browser mechanics, and the target packages are thin. Waits name an explicit condition and never sleep. Any state that needs the owner is reported at once with exit 10, never waited out. Nothing secret is printed. The driver owns the mechanics. The Keel plugin helps agents find the driver. Each operator sets consent rules and local device policy.

## Packages

| package | layer | wave | purpose |
|---|---|---|---|
| drive | core | 3 | The interaction contract: the Driver interface, the locator and condition grammars, the closed error, exit, owner-reason and resource enums, the envelope, the scratch policy and FakeDriver. |
| proc | adapter | 4 | The one owner of process ownership: group spawn and kill, claims, the supervisor, teardown, runBounded, holders, device leases and launch.json services. |
| measure-harness | adapter | 4 | On-device measurement: a signed host app and UI-test runner that execute command scripts, a calibration page and video analysis. |
| browser | adapter | 5 | The one browser package: launch, profiles, attach, recorder, waits, measure, ./detect, ./fence, ./pdf, ./pdf-sidecar and ./driver. |
| drive-cli | tooling | 6 | The `drive` command: live sessions, one-shot checks, `drive run` for Node and Python, claim, doctor and status. Device targets load lazily. |
| ios-device | adapter | 7 | Physical iOS device sessions: devicectl discovery, a leased persistent runner, CoreDevice capture, verified typing, owner-state detection and harness runs. |
| ios-sim | adapter | 8 | The iOS Simulator driver: shared boot holders, WebKit inspector for web content, calibrated taps, native-setter and real-keyboard typing. |
| android | adapter | 9 | Android v1, sized to the evidence: device resolution, install, launch, leased shell, grant, settings append, screencap, logcat and keys. |

Built so far: drive (wave 3), proc and measure-harness (wave 4), browser (wave 5), drive-cli (wave 6) and ios-device (wave 7). None is published yet; publication waits on keel's release workflow. ios-sim and android wait for their waves.

### drive

- **What it is**: The contract that every target and consumer shares. There is one verb set for four targets. Every Driver method is required, and `capabilities` is the only switch: a verb outside a target's capabilities returns `UNSUPPORTED` with a hint and never fakes a result. Coordinates carry units: `css:X,Y` is page coordinates and `pt:X,Y` is screen points. A bare `X,Y` is a `USAGE` failure wherever both units exist, and takes the one unit where only one exists. The CLI has no sleep verb. Default timeouts are 10 s for web and simulator, 15 s for ios-device and android, 60 s for server start and 120 s for runner start. drive also owns the rules every target would otherwise copy: the `UNSUPPORTED` answer, the unit check, the wait loop and its timeout message, the meaning of a URL pattern, artifact naming and the envelope conversion.
- **Public surface**:
```ts
// drive (neutral root)
export const TARGET_KINDS: readonly ['web', 'ios-sim', 'ios-device', 'android']; export type TargetKind = (typeof TARGET_KINDS)[number];
export const VERBS: readonly ['open','tap','drag','pinch','type','key','scroll','wait','shot','tree','measure','logs','requests','eval','trace']; export type Verb = (typeof VERBS)[number];
export const POINT_UNITS: readonly ['css', 'pt']; export type PointUnit = (typeof POINT_UNITS)[number];
export type Point = { unit: PointUnit; x: number; y: number };
export const UNITS_BY_TARGET: Readonly<Record<TargetKind, readonly PointUnit[]>>;   // web css; ios-sim css and pt; ios-device and android pt
export type Locator = { by: 'css'; selector: string } | { by: 'role'; role: string; name?: string } | { by: 'text'; text: string; exact?: boolean }
  | { by: 'label'; label: string } | { by: 'id'; id: string } | { by: 'point'; at: Point };
export type Condition = { kind: 'visible' | 'hidden'; at: Locator } | { kind: 'text'; text: string } | { kind: 'url'; pattern: string }
  | { kind: 'js'; expr: string } | { kind: 'frontmost'; app: string } | { kind: 'keyboard'; up: boolean } | { kind: 'quiet'; quietMs: number };
export const NEEDS_OWNER_REASONS: readonly ['device-locked','automation-passcode','trust-prompt','developer-mode-off','signing-needs-desktop',
  'sudo-required','consent-required','unknown-device-prompt']; export type NeedsOwnerReason = (typeof NEEDS_OWNER_REASONS)[number];
export const RESOURCE_TYPES: readonly ['sim', 'runner', 'android-device']; export type ResourceType = (typeof RESOURCE_TYPES)[number];
export const EXIT: { ok: 0; failed: 1; usage: 2; missing: 3; unreachable: 4; timeout: 5; busy: 6; unsupported: 7; owner: 10 /* 8 and 9 left free so owner states stand apart */ };
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
export const DEFAULT_TIMEOUT_MS: Readonly<Record<TargetKind | 'server' | 'runner', number>>;
export const SCRATCH_ENV: 'KEEL_DRIVE_SCRATCH';

// grammar: refusals are USAGE, and the hint names the valid forms
export interface LocatorOptions { requireUnit?: boolean; unit?: PointUnit }   // requireUnit refuses a bare X,Y; otherwise it takes unit (default css)
export function locatorOptionsFor(kind: TargetKind): LocatorOptions;          // from UNITS_BY_TARGET
export function parseLocator(s: string, o?: LocatorOptions): Result<Locator, DriveFailure>; export function formatLocator(l: Locator): string;
export function parseCondition(s: string, o?: LocatorOptions): Result<Condition, DriveFailure>; export function formatCondition(c: Condition): string;
export function parsePoint(s: string, o?: LocatorOptions): Result<Point, DriveFailure>; export function formatPoint(p: Point): string;  // always with its unit
export const LOCATOR_FORMS: readonly string[]; export const CONDITION_FORMS: readonly string[];
export function urlMatches(url: string, pattern: string): boolean;   // with * a glob over the whole URL, otherwise a substring

// failures: one kind per code, written upper-case as on the wire, each with the same payload
export interface WaitDetails { condition: string; timeoutMs: number; elapsedMs: number; last?: string }
export interface DriveDetails { holder?: string; until?: string; tail?: string[]; wait?: WaitDetails }
export interface DrivePayload { hint: string /* never empty */; needsOwner?: NeedsOwnerReason; details?: DriveDetails }
export const DriveFailures: Failures<{ USAGE: DrivePayload; TOOL_MISSING: DrivePayload; BROWSER_MISSING: DrivePayload; CHANNEL_MISSING: DrivePayload;
  LAUNCH_FAILED: DrivePayload; ATTACH_FAILED: DrivePayload; DISPLAY_UNAVAILABLE: DrivePayload; PROFILE_LOCKED: DrivePayload; SERVER_NOT_UP: DrivePayload;
  SERVER_EXITED: DrivePayload; WAIT_TIMEOUT: DrivePayload; TARGET_NOT_FOUND: DrivePayload; TARGET_COVERED: DrivePayload; TAP_MISSED: DrivePayload;
  TYPE_MISMATCH: DrivePayload; KEYBOARD_NOT_UP: DrivePayload; DEVICE_NOT_FOUND: DrivePayload; DEVICE_UNREACHABLE: DrivePayload;
  TUNNEL_UNAVAILABLE: DrivePayload; RUNNER_NOT_READY: DrivePayload; RUNNER_SHARED: DrivePayload; LEASE_HELD: DrivePayload; UNSUPPORTED: DrivePayload;
  NEEDS_OWNER: DrivePayload; TEARDOWN_INCOMPLETE: DrivePayload }>;
export type DriveFailure = FailureOf<typeof DriveFailures>; export type DriveErrorCode = DriveFailure['kind'];
export type DriveWireFailure = ReturnType<typeof DriveFailures.toWire>;   // kind, message and payload; never the cause
export function exitOf(kind: DriveErrorCode): ExitCode;
export function exitOfFailure(f: Pick<DriveFailure, 'kind' | 'needsOwner'>): ExitCode;   // 10 whenever needsOwner is set, whatever the kind
export function needsOwnerFailure(reason: NeedsOwnerReason, message: string, hint: string, d?: DriveDetails): DriveFailure;
export function unsupported(verb: Verb, d: { kind: TargetKind; capabilities: ReadonlySet<Verb> }): Result<never, DriveFailure>;  // the hint lists what the target supports
export function checkPoint(kind: TargetKind, p: Point): DriveFailure | undefined;   // USAGE for a unit the target lacks
export function checkTimeout(timeoutMs: number): DriveFailure | undefined;         // USAGE unless finite and at least 0

// what the verbs return
export interface Rect { unit: PointUnit; x: number; y: number; width: number; height: number }
export const TAP_LANDINGS: readonly ['verified', 'unverified']; export type TapLanding = (typeof TAP_LANDINGS)[number];
export interface TapReport { at: Point; landing: TapLanding; target?: string }   // a tap seen to miss is TAP_MISSED instead
export const ARTIFACT_KINDS: readonly ['screenshot', 'recording', 'trace', 'file']; export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export interface Artifact { kind: ArtifactKind; path: string /* inside scratch */; mime: string; bytes?: number }
export const artifactSchema: z.ZodType<Artifact>;
export interface A11yNode { role: string; name?: string; value?: string; id?: string; frame?: Rect; states?: readonly string[]; children?: readonly A11yNode[] }
export interface LocatorMeasurement { of: 'locator'; at: Locator; found: boolean; visible?: boolean; rect?: Rect; text?: string; metrics?: Record<string, number> }
export interface ExpectMeasurement { of: 'expect'; condition: Condition; met: boolean; last?: string }
export type Measurement = LocatorMeasurement | ExpectMeasurement;   // one per locator, then one per expectation, in the order given
export interface LogEntry { mark: number; at: number; level: Level; source: string; text: string }   // text redacted
export interface RequestEntry { mark: number; method: string; url: string /* redacted */; resourceType?: string; status?: number;
  startedAt: number; endedAt?: number /* missing while in flight */; bytes?: number; failure?: string }
export interface SessionState { kind: TargetKind; closed: boolean; url?: string; title?: string; app?: string; pid?: number; keyboardUp?: boolean;
  tracing: boolean; marks: { logs: number; requests: number } }   // the last mark handed out, 0 before the first
export const TEARDOWN_OUTCOMES: readonly ['stopped', 'kept', 'already-gone', 'failed']; export type TeardownOutcome = (typeof TEARDOWN_OUTCOMES)[number];
export interface TeardownItem { what: string; outcome: TeardownOutcome; reason?: string }
export interface TeardownReport { items: readonly TeardownItem[]; complete: boolean }   // complete is false when any item failed; a kept item still counts as complete
export function notStopped(report: TeardownReport): readonly TeardownItem[];   // the failed and kept items: empty when everything stopped or was already gone
export type OpenTarget = { url: string } | { app: string; args?: string[]; env?: Record<string, string>; relaunch?: boolean };
export const TYPE_VIAS: readonly ['set', 'keys', 'runner']; export type TypeVia = (typeof TYPE_VIAS)[number];
export interface LogsOptions { sinceMark?: number; level?: Level }   // sinceMark n: only entries with a mark above n
export interface RequestsOptions { sinceMark?: number }

export interface Driver { readonly kind: TargetKind; readonly capabilities: ReadonlySet<Verb>;
  open(to: OpenTarget): Promise<Result<{ pid?: number }, DriveFailure>>;
  tap(at: Locator, o?: { holdMs?: number }): Promise<Result<TapReport, DriveFailure>>;
  drag(from: Point, to: Point, o?: { pressMs?: number; ms?: number; holdMs?: number }): Promise<Result<void, DriveFailure>>;
  pinch(c: Point, scale: number, o?: { ms?: number }): Promise<Result<void, DriveFailure>>;
  type(text: string, o?: { into?: Locator; replace?: boolean; via?: TypeVia }): Promise<Result<{ value?: string }, DriveFailure>>;
  key(name: string): Promise<Result<void, DriveFailure>>; scroll(o: { into?: Locator; dy?: number }): Promise<Result<void, DriveFailure>>;
  wait(c: Condition, o?: { timeoutMs?: number }): Promise<Result<{ elapsedMs: number }, DriveFailure>>;
  shot(name?: string): Promise<Result<Artifact, DriveFailure>>;   // no shot overwrites another in the session: a name whose file was
                                                                  // already written (an unnamed shot's included, compared without case) is USAGE
  tree(): Promise<Result<A11yNode, DriveFailure>>;
  measure(at: readonly Locator[], o?: { expect?: readonly Condition[] }): Promise<Result<Measurement[], DriveFailure>>;
  logs(o?: LogsOptions): Promise<Result<LogEntry[], DriveFailure>>; requests(o?: RequestsOptions): Promise<Result<RequestEntry[], DriveFailure>>;
  eval(js: string): Promise<Result<unknown, DriveFailure>>;
  trace(op: 'start' | 'stop'): Promise<Result<Artifact | undefined, DriveFailure>>;   // start gives undefined, stop the trace
  state(): Promise<SessionState>; close(): Promise<TeardownReport> }   // close is idempotent: a second close stops nothing and reports complete;
  // after close every verb in capabilities fails with USAGE; verbs outside them stay UNSUPPORTED

// envelope, waits, scratch names, machine config
export interface Envelope { ok: boolean; verb: string; session?: string; data?: Json; artifacts?: readonly Artifact[]; error?: DriveWireFailure }
export const envelopeSchema: z.ZodType<Envelope>;   // ok exactly when error is absent
export function toEnvelope(verb: string, r: Result<unknown, DriveFailure>, o?: { session?: string; artifacts?: readonly Artifact[]; redactor?: Redactor }): Envelope;
export function exitOfEnvelope(e: Envelope): ExitCode;   // 0 when ok, else exitOfFailure
export interface Probe { met: boolean; last?: string }
export interface WaitContext { title?: string; url?: string; recent?: readonly string[] }
export function pollUntil(probe: () => Probe | DriveFailure | Promise<Probe | DriveFailure>, o: { clock: Clock; condition: Condition; timeoutMs: number;
  pollMs?: number /* 100 */; context?: () => WaitContext | Promise<WaitContext>; redactor?: Redactor }): Promise<Result<{ elapsedMs: number }, DriveFailure>>;
export function waitTimeoutFailure(i: { condition: Condition; timeoutMs: number; elapsedMs: number; last?: string; context?: WaitContext; redactor?: Redactor }): DriveFailure;
export function artifactPath(scratch: string, name: string, ext: string): Result<string, DriveFailure>;
export interface MachineConfig { aliases?: Record<string, string>; signing?: { team?: string; bundlePrefix?: string };
  runner?: { project?: string; derivedData?: string; port?: number }; harness?: { dir?: string }; simulator?: { name?: string; runtime?: string };
  channels?: string[]; appiumCaps?: Record<string, Json> }
export const machineConfigSchema: z.ZodType<MachineConfig>;   // strict at every level: an unknown key is refused
export function deviceLabel(id: string, aliases?: Record<string, string>, o?: { ordinal?: number }): string;   // the alias, else 'unaliased device' or 'unaliased device N'
// ./node
export function scratchDir(o: { session: string; env: Record<string, string | undefined>; paths: KeelPaths; cwd?: string; ceiling?: string; logger?: Logger }): Result<string, DriveFailure>;
export function assertInScratch(path: string, scratch: string): Result<string, DriveFailure>;   // the path to write to
export function machineConfigPath(paths: KeelPaths): string;   // <config>/drive.json
export function readMachineConfig(paths: KeelPaths, o?: { logger?: Logger }): Result<MachineConfig, DriveFailure>;   // a missing file reads as {}
// ./testing
export interface DriverSubject { driver: Driver; scratch: string; unmet: Condition; met?: Condition; pass?(ms: number): Promise<void>; produce?(): Promise<void> }
export const driverContract: Contract<DriverSubject>;
export function describeDriverConformance(make: () => DriverSubject | Promise<DriverSubject>, api: TestApi, o?: RunOptions): void;
export interface GrammarRow<T> { text: string; value: T; canonical?: string }
export const grammarTable: { locators: GrammarRow<Locator>[]; conditions: GrammarRow<Condition>[]; refusedLocators: string[]; refusedConditions: string[] };
// ./testing/driver
export class FakeDriver implements Driver { constructor(o: { clock: Clock; scratch: string; screens: readonly FakeScreen[]; kind?: TargetKind /* web */;
    capabilities?: Iterable<Verb> /* every verb */; routes?: Record<string, string>; apps?: Record<string, string>; eval?(js: string, screen: FakeScreen): unknown; pollMs?: number /* 50 */ });
  readonly calls: FakeCall[]; readonly artifacts: Artifact[]; get screen(): FakeScreen; failNext(verb: Verb, failure: DriveFailure): void }
export interface FakeScreen { name: string; tree: A11yNode; url?: string; title?: string; app?: string; keyboardUp?: boolean; taps?: Record<string, string>;
  keys?: Record<string, string>; after?: { ms: number; to: string }; logs?: readonly FakeLogLine[]; requests?: readonly FakeRequest[]; needsOwner?: NeedsOwnerReason }
export interface FakeLogLine { level: Level; text: string; source?: string /* console */ }
export interface FakeRequest { url: string; method?: string /* GET */; status?: number; ms?: number /* 0 */ }
export interface FakeCall { verb: Verb | 'state' | 'close'; args: readonly unknown[] }
```
- **Rules**:
  - Grammar. The value is everything after the first `=`, so every value can be written verbatim, and `format*` reads back to the same value for every value the grammar can express. Coordinates are decimal numbers with an optional exponent (`1e+21`), so every finite coordinate round-trips, -0 included. Coordinates follow JSON's number form, leading zeros allowed: `.5`, `1.`, `+1` and spaces are refused, and every malformed number gets the same message. The types are wider than the grammar: an empty value, a role that is not a letter followed by letters, digits, `_` and `-`, an empty accessible name, a non-finite coordinate and a `quietMs` that is not a whole number of at least 1 have no written form, and formatting one is a bug and throws an InvariantError. `=` separates a name from its value and `:` a unit from its coordinates.
    - Locators: `css=SELECTOR`, `role=ROLE`, `role=ROLE:NAME`, `text=TEXT` (contains), `text-is=TEXT` (exact), `label=LABEL`, `id=ID`, `css:X,Y`, `pt:X,Y` and a bare `X,Y`. Exact text has its own prefix because quoting cannot round-trip a substring that is itself quoted.
    - Conditions: `visible=LOCATOR`, `hidden=LOCATOR`, `text=TEXT`, `url=PATTERN`, `js=EXPR`, `frontmost=APP`, `keyboard=up|down` and `quiet=MS` (whole milliseconds, at least 1). A `url=` pattern with `*` is a glob over the whole URL; without one it is a substring. Every target matches through `urlMatches`.
  - Exit codes per kind: 1 for LAUNCH_FAILED, SERVER_EXITED, TARGET_NOT_FOUND, TARGET_COVERED, TAP_MISSED, TYPE_MISMATCH, KEYBOARD_NOT_UP and TEARDOWN_INCOMPLETE. 2 for USAGE. 3 for TOOL_MISSING, BROWSER_MISSING, CHANNEL_MISSING, DISPLAY_UNAVAILABLE and DEVICE_NOT_FOUND. 4 for ATTACH_FAILED, DEVICE_UNREACHABLE, TUNNEL_UNAVAILABLE and RUNNER_NOT_READY. 5 for SERVER_NOT_UP and WAIT_TIMEOUT. 6 for PROFILE_LOCKED, RUNNER_SHARED and LEASE_HELD. 7 for UNSUPPORTED. 10 for NEEDS_OWNER. `exitOfFailure` gives 10 for any failure that names an owner reason, so an owner state stands apart even when a target reports it under another kind.
  - Every failure carries a non-empty hint; the wire schema enforces it.
  - Waits go through `pollUntil`. It looks at once, then every `pollMs` on the injected clock, and looks once more at the deadline. A probe that returns a DriveFailure (an owner state, a device gone) ends the wait with it at once. `WAIT_TIMEOUT` names the condition, the timeout, the elapsed time, the last value, the page title and the redacted URL, and carries the same numbers in `details.wait` and the last ten recent errors in `details.tail`. A caller's timeout below 0 or not finite is USAGE.
  - `toEnvelope` reports the Artifact that `shot` or `trace` returns under `artifacts`. Every other value goes under `data`, whatever its shape, so an `eval` result shaped like an artifact stays data. A failure goes out in its wire form, never with its cause. Data, messages, hints and details pass the Redactor: the credential shapes by default, plus exact values when one is given.
  - Marks on logs and requests are 1-based sequence numbers per session. `sinceMark: n` returns the entries with a mark above n.
  - `scratchDir` and `readMachineConfig` log where the setting came from at debug level (`drive.scratch`, `drive.config`). Nothing else in drive logs.
- **Depends on**: base, result, log (root and ./redact); zod as a peer; contract-kit in ./testing only.
- **Injected seams**: Driver, which each target implements and drive-cli and product flows consume. The Clock goes into `pollUntil` and FakeDriver, and the Redactor into the envelope and the timeout message. The session name, env, paths, the working directory, the git-root ceiling and the logger are passed to ./node.
- **Conformance kit**: `driverContract` has fixed cases that each check what the subject's `capabilities` call for:
  - kind and capabilities come from the closed sets;
  - every verb outside the capabilities returns UNSUPPORTED (exit 7) with a hint naming the verb, and no verb inside them does;
  - shot writes only inside scratch, and names such as `../escape`, `a/b` and `/abs` are refused or kept inside, and a repeated name or an unnamed shot's file name is refused as USAGE;
  - wait fails with WAIT_TIMEOUT whose message and `details.wait` name the condition, the timeout, the elapsed time and the last value, and a timeout below 0 or not finite is USAGE;
  - a bare `X,Y` is refused where both units exist, and a point in a unit the target lacks is USAGE for every verb that takes one;
  - logs and requests hold entries (after the subject's optional `produce`), their marks rise, and `sinceMark` returns exactly the later ones;
  - answers wrapped by `toEnvelope` validate against `envelopeSchema`;
  - owner states exit 10, in the failure and in its envelope, compared with a literal 10 rather than the code under test;
  - close is idempotent; after it every verb in capabilities fails with USAGE and every other verb answers UNSUPPORTED.

  Every failure seen carries a hint, matches the wire schema and exits 10 exactly when it is an owner state. A subject that cannot produce log or request entries skips the marks case with a recorded reason. `grammarTable` holds the round-trip rows and the refused forms, for any reader of the grammar. FakeDriver passes the contract as web with every verb, ios-sim, android with five verbs and a driver with none. Broken FakeDriver variants prove each case can fail: a verb outside the capabilities that fakes a result, a shot outside scratch, a timeout that names nothing, a bad timeout answered with anything but USAGE, typing at a point in a unit the target lacks, logs that return nothing or ignore `sinceMark`, a close that stops something twice, a session that still answers a verb other than the first after close, a closed session that answers a verb in its capabilities with UNSUPPORTED, and a shot that overwrites an earlier one. With NEEDS_OWNER mapped to the wrong exit code, the owner case fails. FakeDriver plays scripted screens on the injected clock with no timers: taps, keys and `after` move between screens, css locators match `#id` only, an unrouted URL or app is LAUNCH_FAILED, and a screen with `needsOwner` makes every verb fail with NEEDS_OWNER while it shows. Routes and apps match the whole URL or app identifier exactly; an unnamed shot is the first `shot-N` not yet handed out; on a fake clock a wait settles only while the clock is advanced.
- **Lineage**:
  - Designed new: errors carry code, message, hint and redacted details. The codes are a closed set declared with defineFailures, each mapped to an exit code.
  - Designed new: a small step grammar whose errors name the valid forms. Locators and conditions are shared across targets and carry explicit units, because a fixed screen offset is a unit confusion.
  - Agent session scripts in mobile-code and the platform repository, where fixed sleeps dominate and the 30 s default timeout is the top error. Fixed: no sleep verb, stated defaults, and timeout messages that name the title, the redacted URL and recent errors.
- **Not included**:
  - Redaction patterns: they live in log/redact.
  - The Exec seam: proc owns it.
  - Python bindings: drive-cli ships keel_drive.py.

The scratch policy works like this. Artifacts go to `KEEL_DRIVE_SCRATCH`, else `<git root>/.claude/tmp/drive/<session>/`, else `<cache>/drive/scratch/<session>/`. `KEEL_DRIVE_SCRATCH` must be absolute and is used as given; a relative value is USAGE. The other two are created 0700. The git root is the nearest folder at or above the working directory that holds a `.git` folder or file. `scratchDir` returns the directory with symlinks resolved. A session name is a plain name, checked with base's `isPlainName`: one segment of letters, digits, `.`, `-` and `_` that starts with a letter or digit, at most 64 characters. An artifact name follows the same rule at up to 100 characters and may not contain `..`. A name that already ends in the artifact's extension keeps it instead of gaining a second one. An output path outside scratch is refused, and there is no escape flag. `assertInScratch` checks a path after resolving `..` and symlinks, and follows a dangling symlink to its target, because a write through it creates the target. Machine identity lives in `<config>/drive.json`, which the CLI never writes. It holds device aliases, signing team and bundle prefix, runner and harness paths, the default simulator, preferred channels and base Appium caps. A missing file is an empty config; bad JSON or an unknown or invalid setting is USAGE naming the file and the field. `channels` stays a list of strings, because the channel names belong to browser. Human output shows device identifiers only as aliases: a device without one shows as `unaliased device`, or `unaliased device N` with its place in discovery order, with no part of its identifier, and the output tells the person to add an alias.

### proc

- **What it is**: Owns starting child processes and guarantees they stop. Processes, locks and directories are generic claims. Shared resources such as a simulator are claims with holder records kept machine-wide, so a resource another session still holds survives this session's stop. Adopted things are never stopped: a simulator the user booted, a shared runner, Appium, a user's dev server or an attached browser. proc depends on no device or driver concept, because `Claim` is generic over `ResourceType extends string`. It takes `TeardownReport` and `TEARDOWN_OUTCOMES` from drive, so a session's close and proc's teardown report in one shape; drive is a runtime peer of `./supervisor`, which checks the supervisor's replies against that outcome list. Built in wave 4; not yet published.
- **Public surface**:
```ts
// proc (node): process table, spawn, kill, bounded runs and the Exec seam
export interface Proc { pid: number; ppid: number; pgid: number; cmd: string }
export const PS_ARGS: readonly string[];   // -A -ww -o pid=,ppid=,pgid=,command=
export function parsePs(text: string): Proc[]; export function readProcs(exec: Exec): Promise<Proc[]>;   // [] when ps fails
export function findOwnerPid(procs: readonly Proc[], selfPid: number, o?: { ownerNames?: readonly string[] /* ['claude'] */;
  transientNames?: readonly string[] /* npm, npx, pnpm, node; a shell running -c is always transient */ }): number | undefined;
export type Exec = (cmd: string, args: readonly string[], o?: { timeoutMs?: number; env?: Record<string, string>; cwd?: string }) => Promise<{ code: number; stdout: string; stderr: string }>;
  // never rejects: 124 timed out, 127 cannot start, 128+n ended by signal n
export const EXEC_EXIT: { timedOut: 124; cannotStart: 127 };
export type StdioMode = 'pipe' | 'inherit' | 'ignore' | number /* an open fd */; export type StdioSpec = StdioMode | readonly [StdioMode, StdioMode, StdioMode];
export interface ChildExit { readonly code: number | null; readonly signal: NodeJS.Signals | null }
export type GroupSignal = 'SIGTERM' | 'SIGKILL' | 'SIGINT' | 'SIGHUP' | 'SIGQUIT' | 'SIGCONT';
export interface Child { readonly pid: number; readonly pgid: number /* equals pid */; readonly stdin: Writable | null; readonly stdout: Readable | null;
  readonly stderr: Readable | null; readonly exited: Promise<ChildExit> /* the leader's exit; never rejects */; exit(): ChildExit | undefined;
  signal(sig: GroupSignal): boolean /* the whole group; false when gone */; onError(cb: (e: Error) => void): Cancel }
export function spawnGroup(cmd: string, args: string[], o: { cwd?: string; env: Record<string, string> /* the whole env */; stdio?: StdioSpec /* 'pipe' */;
  extraFds?: readonly { fd: number; data: string }[] }): Result<Child, ProcFailure>;   // each fd >= 3 and given once (else InvariantError); data is written, then the fd is closed
export type SpawnGroup = typeof spawnGroup;
export function killGroup(pgid: number, o: { graceMs: number; clock: Clock }): Promise<{ killed: boolean; escalated: boolean }>;
  // TERM and CONT, grace, KILL; InvariantError for a pgid that is not a whole number above 1, the caller's own group, or a group led by the caller or its parent
export function assertForeignGroup(pgid: number): void; export function ownProcessGroup(): number | null;
export function runBounded(cmd: string, args: string[], o: { timeoutMs: number; env: Record<string, string>; clock: Clock; cwd?: string; signal?: AbortSignal;
  onLine?: (line: string) => 'continue' | 'abort'; graceMs?: number /* 2000 */; tailLines?: number /* 50 */ }):
  Promise<Result<{ code: number; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; tail: string[] }, ProcFailure>>;
export function boundedExec(deps: { clock: Clock; env: Record<string, string> }): Exec;   // runBounded; timeout 60 s unless given; each call's env laid over deps.env
export function exitCodeOf(exit: ChildExit): number;   // code, else 128 + the signal's number
// proc (node): claims, stoppers, holders and teardown
export type Claim<T extends string> = { kind: 'process'; name: string; pid: number; pgid: number; argvSig: string }
  | { kind: 'resource'; type: T; id: string; startedByUs: boolean } | { kind: 'lock'; path: string; token: string }
  | { kind: 'dir'; path: string; keepOnFailure: boolean };
export type ProcessClaim = Extract<Claim<string>, { kind: 'process' }>;   // likewise ResourceClaim<T>, LockClaim and DirClaim
export interface OwnedRecord<T extends string> { session: string; ownerPid: number; startedAt: number; lastTouch: number; ttlMs: number; keep: boolean; claims: Claim<T>[] }
export const DEFAULT_TTL_MS: number;   // 30 min
export function argvSig(commandLine: string): string;   // 16 hex of SHA-256 over the words; compared with argvSig(ps cmd), so a reused pid never matches
export function processClaim(name: string, leader: { pid: number; pgid: number }, cmd: string, args: readonly string[]): ProcessClaim;
export function claimRunning(name: string, leader: { pid: number; pgid: number }, procs: readonly { pid: number; cmd: string }[], cmd: string, args: readonly string[]): ProcessClaim;  // signed from ps
export function claimKey(c: Claim<string>): string; export function claimWhat(c: Claim<string>): string;   // what names a claim without command line or token
export interface Stopper { stop(id: string): Promise<void>; isGone(id: string): Promise<boolean> }
export interface StopperRegistry<T extends string> { register(t: T, s: Stopper): void; get(t: T): Stopper | undefined }
export function createStopperRegistry<T extends string>(types: readonly T[]): StopperRegistry<T>;   // an unknown type or a second register is an InvariantError
export interface HolderRecord { session: string; pid: number; since: number }
export interface Holders<T extends string> { add(t: T, id: string, h: { session: string; pid: number }): Promise<void>; drop(t: T, id: string, session: string): Promise<void>;
  others(t: T, id: string, session: string): Promise<string[]> }   // a dead pid's hold does not count; an unreadable holder file does
export function createHolders<T extends string>(stateDir: string, o?: { isAlive?: (pid: number) => boolean; clock?: Pick<Clock, 'now'> }): Holders<T>;   // <stateDir>/holders, one file per hold
export type TeardownAction<T extends string> = { kind: 'kill-group'; what: string; claim: ProcessClaim }
  | { kind: 'stop-resource'; what: string; session: string; claim: ResourceClaim<T> } | { kind: 'hand-over'; what: string; session: string; claim: ResourceClaim<T>; to: readonly string[] }
  | { kind: 'release-lock'; what: string; claim: LockClaim } | { kind: 'remove-dir'; what: string; claim: DirClaim }
  | { kind: 'keep'; what: string; reason: string; session: string; claim: Claim<T> } | { kind: 'already-gone'; what: string; claim: Claim<T> }
  | { kind: 'unverified'; what: string; reason: string; claim: Claim<T> } | { kind: 'save-record'; record: OwnedRecord<T> };   // a plan ends with one save-record
export interface TeardownDeps<T extends string> { stoppers: Pick<StopperRegistry<T>, 'get'>; killGroup: typeof killGroup;
  releaseLock(path: string, token: string): Result<Released, LockFailure> | Promise<Result<Released, LockFailure>>;   // file-lock's releaseByToken
  removeDir(path: string): Promise<'removed' | 'gone'>; saveRecord(r: OwnedRecord<T> | undefined): Promise<void>; procs(): Promise<Proc[]>;
  holders?: Holders<T>; graceMs: number; stepTimeoutMs: number; clock: Clock; logger: Logger }
export const STEP_TIMEOUT_MS: number;   // 30 s per teardown step
export function teardownPlan<T extends string>(r: OwnedRecord<T>, live: { procs: Proc[]; otherHolders(t: T, id: string): string[] }): TeardownAction<T>[];
export function executePlan<T extends string>(plan: TeardownAction<T>[], deps: TeardownDeps<T>): Promise<TeardownReport>; // one failure never stops the rest
export function findOrphans<T extends string>(records: OwnedRecord<T>[], procs: Proc[]): TeardownAction<T>[];
export function watchdogVerdict(i: { record?: OwnedRecord<string>; ownerAlive: boolean; now: number; unreadable: boolean }): 'wait' | 'teardown' | 'exit';
export function nodeTeardownDeps<T extends string>(o: { stoppers: Pick<StopperRegistry<T>, 'get'>; saveRecord(r: OwnedRecord<T> | undefined): Promise<void>; holders?: Holders<T>;
  exec?: Exec; clock?: Clock; logger?: Logger; graceMs?: number; stepTimeoutMs?: number }): TeardownDeps<T>;
export function assertRemovableDir(path: string): void; export function removeClaimedDir(path: string): Promise<'removed' | 'gone'>;
  // never /, a child of /, a directory two levels down outside a temporary folder, home or above, a child of home, os.tmpdir() or /tmp,
  // /var/tmp, /dev/shm or above; checked as written and with the parent's links resolved
export interface InProcessOwner<T extends string> { claim(c: Claim<T>): void; cleanup(): Promise<TeardownReport> }
export function inProcessOwner<T extends string>(deps: TeardownDeps<T>, o?: { session?: string }): InProcessOwner<T>;
export const LAUNCH_CONFIG_PROBLEMS: readonly ['missing', 'malformed', 'no_match', 'ambiguous', 'shell_command', 'no_command']; export type LaunchConfigProblem = (typeof LAUNCH_CONFIG_PROBLEMS)[number];
export const ProcFailures: Failures<{ spawn_failed: { cmd: string /* program only */ }; port_in_use: { port: number }; server_not_up: { tail: string[] };
  server_exited: { tail: string[] }; lease_held: { holder: string; until: number }; no_lease: {}; state_unreadable: {}; aborted: {};
  session_exists: { session: string }; bad_launch_config: { reason: LaunchConfigProblem } }>;
export type ProcFailure = FailureOf<typeof ProcFailures>;   // lease_held.until is epoch ms; drive-cli formats it once
// ./supervisor
export interface LaunchSpec { name: string; cmd: string; args: readonly string[]; cwd?: string; env: Record<string, string>; logFile?: string }
export interface SupervisorDeps<T extends string> { types: readonly T[]; module?: string | URL /* exports stoppers(), handlers, logger */; ownerPid?: number;
  exec?: Exec; env?: Record<string, string>; tickMs?: number /* 15 s */; graceMs?: number; startTimeoutMs?: number /* 10 s */; clock?: Clock }
export type SupervisorRequest = { op: 'launch'; launch: LaunchSpec } | { op: 'claim'; claim: Claim<string> } | { op: 'touch' } | { op: 'hold'; type: string; resource: string }
  | { op: 'disarm' } | { op: 'cleanup' } | { op: 'status' } | { op: 'call'; name: string; args?: Json };
export type ReleaseSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
export class Supervisor<T extends string> { readonly session: string; readonly stateDir: string; readonly pid: number;
  static start<T extends string>(o: { session: string; stateDir: string; ttlMs?: number; keep?: boolean; deps: SupervisorDeps<T> }): Promise<Result<Supervisor<T>, ProcFailure>>;
  static adopt<T extends string>(session: string, stateDir: string): Promise<Supervisor<T> | undefined>;
  launch(l: LaunchSpec): Promise<Result<{ pid: number; logFile: string; logOffset: number }, ProcFailure>>;   // logOffset: where this launch's output begins in the log
  claim(c: Claim<T>): Promise<void>; touch(): Promise<void>; holdArgv(t: T, id: string): Promise<void>; request(r: SupervisorRequest): Promise<Json>;
  disarm(): Promise<void>; cleanup(): Promise<TeardownReport>; detach(): void; onSignals(o?: { exit?: (code: number) => void; signals?: readonly ReleaseSignal[] }): Cancel }
export class SupervisorError extends Error { readonly kind: string; readonly details: Json | undefined }
export interface SessionFile<T extends string> { record: OwnedRecord<T>; supervisor: { pid: number; socket: string } }
export function readSession(stateDir: string, session: string): SessionFile<string> | undefined | 'unreadable';
export function readSessions(stateDir: string): { sessions: SessionFile<string>[]; unreadable: string[] };
// ./lease  (exclusive per device; state under the caller's stateDir)
export interface Lease { device: string; holder: string; reason: string; until: number; ownerPid?: number; external: boolean; startedAt: number }
export function claimLease(o: { device: string; holder: string; minutes: number; reason: string; external?: boolean; ownerPid?: number; stateDir: string; clock: Clock;
  isAlive?: (pid: number) => boolean; exec?: Exec }): Promise<Result<Lease, ProcFailure>>;   // minutes <= MAX_LEASE_MINUTES; ownerPid defaults to the session owner unless external
export function currentLease(device: string, stateDir: string, o?: { clock?: Clock; isAlive?: (pid: number) => boolean }): Promise<Lease | undefined>;
export function requireLease(device: string, holder: string, stateDir: string, o?: { clock?: Clock; isAlive?: (pid: number) => boolean }): Promise<Result<Lease, ProcFailure>>;
  // no_lease, lease_held, or state_unreadable for a lease file that cannot be read (never no_lease)
export function releaseLease(l: Lease, stateDir: string, o?: { clock?: Clock; isAlive?: (pid: number) => boolean }): Promise<Result<void, ProcFailure>>;
  // only the lease with l's holder and startedAt; state_unreadable when it could not be released
export const LEASE_MUTEX_WAIT_MS: number /* 500 */; export const MAX_LEASE_MINUTES: number /* a year */;
// ./service
export interface LaunchConfig { name: string; cmd: string; args: string[]; cwd: string; env: Record<string, string>; port?: number; autoPort: boolean }
export function readLaunchConfig(projectDir: string, name?: string): Result<LaunchConfig, ProcFailure>;   // .claude/launch.json under projectDir (absolute or relative to the working directory), incl. autoPort and program; never a shell
export function startService(cfg: LaunchConfig, owner: Supervisor<string> | InProcessOwner<string>, o?: { readyPath?: string; timeoutMs?: number /* 30 s */;
  env?: Record<string, string> /* default: the caller's BASE_ENV_NAMES and LC_* only, never its whole environment */; host?: string; logFile?: string; clock?: Clock; fetch?: typeof fetch }):
  Promise<Result<{ url: string; exited(): boolean; tail(): string[] }, ProcFailure>>;  // autoPort waits on the port actually bound
export function freePort(host?: string): Promise<number>; export function portFree(port: number): Promise<boolean>;   // bindable on every LOCAL_BIND_HOSTS address; a port outside 1..65535 is an InvariantError
export const LOCAL_BIND_HOSTS: readonly string[];   // 127.0.0.1, ::1, 0.0.0.0, ::
export function scrapeLocalUrl(line: string): { host: string; port: number } | undefined;
export const SERVICE_POLL_MS: number /* 100 */; export const SERVICE_TIMEOUT_MS: number /* 30_000 */;
export const BASE_ENV_NAMES: readonly string[];   // PATH, HOME, USER, LOGNAME, SHELL, TMPDIR, LANG, LANGUAGE, TERM, TZ: with LC_*, what startService passes when o.env is not given
// ./testing: ExecSubject, execContract, describeExecConformance, EXEC_CONTRACT_FIXTURES, StopperSubject, stopperContract, describeStopperConformance,
//   AUTO_PORT_SERVER, writeAutoPortLaunch(projectDir, name = 'web')
// ./testing/exec: fakeExec (fixture-keyed by execKey), execKey   ./testing/stopper: fakeStopper   ./testing/teardown: recordingTeardownDeps, memoryHolders
```
- **Depends on**: base (root and ./paths), result, log, drive (`TeardownReport` and `TEARDOWN_OUTCOMES`, a runtime peer of `./supervisor`), file-lock, file-store (atomic 0600 records); zod as a peer; contract-kit in ./testing only.
- **Injected seams**: Exec, Stopper (each device package registers one per ResourceType; the supervisor process loads them from the module named in `SupervisorDeps.module`), TeardownDeps, the process-table supplier, Holders, Clock and logger. `stateDir` is passed in. drive-cli passes `<state>/drive/` for sessions, holders and leases.
- **Conformance kit**: `execContract` holds boundedExec and fakeExec to one meaning: exit code with stdout and stderr, the call's env and nothing else, the call's cwd, a passed deadline as 124, a missing program as 127, and a signal as 128 plus its number. `stopperContract` checks that a running resource is not gone, that isGone is true after stop, that a second stop resolves, that stopping an id that runs nothing resolves, and that stopping one resource leaves another running. Table tests cover teardownPlan, executePlan, findOrphans, watchdogVerdict and findOwnerPid with ps and holder fixtures. A spawnGroup table case starts a child that reads each extra fd, sees EOF after the data, and finds the data in neither its argv nor its env. A shared-resource table checks the handover: A boots, B adopts, A stops and the resource passes to B, then B stops and it shuts down. Lifecycle tests cover keep (past the owner's death and the TTL), parent death, the idle TTL refreshed by every call, TERM, INT and HUP to the supervisor, onSignals' first and second signal, and a SIGKILLed CLI. Lease tests cover held, expired, stale owner (explicit and the default session owner), external holder, two claims at once, a busy mutex, renewal by the same holder, a release that leaves another holder's lease, an unreadable lease file left alone, and out-of-range minutes. Teardown tests cover a leader that exited while its group still runs, and a service that retitles itself. An autoPort fixture is included (`writeAutoPortLaunch`).
- **Lineage**:
  - Designed new: a detached IPC supervisor with a persistent group leader, bounded cleanup after a SIGKILLed CLI, and a second signal releasing the CLI. It is reusable rather than one-shot: claims are typed, sessions can be adopted by name, and one-shots get the lighter in-process owner.
  - mobile-code `scripts/ios-sim/lib/ownership.mjs`, `watchdog.mjs`: keeps the pure plan-and-execute model, the `claude` ancestor as owner, the TTL refreshed per call, an unreadable state file meaning wait, and port plus token ownership (never pkill). Fixed: the untyped `owned` object becomes the generic Claim, and holder records stop a peer's simulator from being shut down under it.
  - Designed new: a lease records its holder and start time and releases only its own record. Leases use file-lock for the atomic create.
  - legato `scripts/device/ctl.sh` run_bounded_tool and nestfinder drive-pages startStack: keep host deadlines in a private group, TERM then grace then KILL, the free-port check and the log tail. Fixed: one runBounded with line callbacks that abort early on an owner-only state.
  - mobile-code daemon git runner: its generic timeout and in-flight kill become runBounded. Worktree helpers stay product code.
- **Not included**:
  - Locks: file-lock owns them. A `{ kind: 'lock', path, token }` claim is released with file-lock's `releaseByToken`; proc keeps no token check of its own.
  - Server signals and drain: lifecycle owns them.
  - Supervisor exit codes and service installers: these are machine configuration.
  - Listener discovery via lsof and /proc: this is mobile-code product code.
  - Forwarding job-control signals (SIGTSTP, SIGSTOP) to a group: `GroupSignal` leaves them out.

The holder child started by `holdArgv` names the resource id on its argv, so the process table alone shows which resource is held, and `ps` or `drive doctor` can read it without asking the supervisor. Its argv ends in `hold <type> <id>`. A session that joins a resource another session started claims it with `startedByUs: true`; whichever holder leaves last stops it, and the stop looks at the holders again right before it acts, so two sessions stopping at once never both keep it. A process claim is signed from the process table right after the spawn (`claimRunning`), because a shebang script shows its interpreter there. The supervisor holds the session's lock for its life and answers on a 0600 socket; when `<stateDir>/sessions` is too deep for a unix socket path, the socket moves to `/tmp/keel-<uid>`, a directory made with base's `ensurePrivateDir`, which refuses a link or another user's directory there. Each launched command, and each service `startService` starts under either owner, runs under a persistent group leader that is claimed before the command starts. Its argv never changes, so a command that retitles itself is still stopped; its group id cannot pass to another process while anything of it runs; and it KILLs its group if the process that started it vanishes. A claimed leader that is gone while members of its group still run has its group stopped. A declared service port counts as free only when every local address (127.0.0.1, ::1, 0.0.0.0, ::) can bind it. Live sessions are torn down on stop, on the owner's death, on the idle TTL (30 min, refreshed by every call except status and cleanup), on TERM, INT or HUP to the supervisor, and after a SIGKILLed CLI. `findOrphans` stops only orphans whose owner is dead. runBounded stops the rest of the group whatever ends the run, a normal exit included. killGroup sends one TERM: a TERM that lands while a shell forks misses the new child, and the KILL after the grace catches it. A spawnGroup child leads a new session, so a terminal's Ctrl-C does not reach it; a caller forwards signals with `child.signal`. Node discards a child's unread pipe output when the child exits, so a consumer attaches its readers before its first await. agent-stdio's Node Spawner uses spawnGroup (with extraFds for credentials) and killGroup; wrapping stays in agent-stdio's wrapSpawner. test-gate takes `SpawnGroup`, and pg-test's Docker runner runs on `boundedExec`. Supervisor.request rejects with an `invalid` SupervisorError for an op it does not take or a malformed request; a dir claim teardown would refuse is refused when claimed. `status().exited` is keyed by the pid launch returned. A failed startService (server_not_up) leaves the service running and claimed until the owner's teardown. runBounded and the teardown stop the group: a descendant that starts a group or session of its own is outside it. Still waiting: agent-stdio's switch, and the timetracking git calls, which use runBounded when it adopts keel.

### measure-harness

- **What it is**: A leaf package of assets plus a pure script parser. It contains a signed XCTest host app and UI-test runner (xcodegen spec). The runner executes a command script in its own small language (bare screen points and a `wait` command; drive-cli passes it through and does not reinterpret it): app, activate, launch, home, guard, wait, shot, tree, state, frame, exists, value, tap, press, tapid, taplabel, tapcontains, type, drag, 60 Hz paths, pinch, and clock (the picture-in-picture clock of the host app). Every input command checks the guard; `clock` is exempt, because it taps the host app's own buttons and then returns to the app in use. A guard stays in effect for the rest of the script. The package also has the hand-calibration page and the video analysis (`analyze.py`: clock, track, fit). It runs the on-device measurements the design documents call for. The TypeScript entry spawns nothing; `analyze.py` runs ffmpeg and ffprobe with argument lists and time limits scaled to the video's length. Built in wave 4; not yet published. Its Xcode project builds unsigned for the iOS Simulator (no signing team needed with CODE_SIGNING_ALLOWED=NO); the installed command has also run the signed harness on a physical iPhone. The packages ios-device and drive-cli consume these assets.
- **Public surface**:
```ts
export const HARNESS_DIR: string;          // Swift sources + project.yml; copied to <cache>/measure-harness/src before xcodegen
export const CALIBRATION_PAGE_DIR: string; export const ANALYZE_PY: string;   // uv script: uv run --script ANALYZE_PY clock|track|fit
export const HARNESS: { spec: 'project.yml'; project: 'Measure.xcodeproj'; scheme: 'Measure'; hostTarget: 'Host'; testTarget: 'UITests';
  bundleSuffix: { host: '.host'; uitests: '.uitests' }; env: { bundlePrefix: 'MEASURE_BUNDLE_PREFIX'; team: 'MEASURE_TEAM' };
  scriptEnv: 'TEST_RUNNER_MSCRIPT'; logPrefix: 'MLOG'; cacheDir: 'measure-harness' };
export const HARNESS_OPS: readonly ['app','activate','launch','home','wait','shot','tree','guard','tap','press','drag','path','tapid','taplabel','exists','type','frame','tapcontains','value','pinch','state','clock'];
export type HarnessOp = (typeof HARNESS_OPS)[number];
export interface HarnessCommand { readonly op: HarnessOp; readonly args: readonly (string | number)[] }
export type HarnessArgs = { readonly [K in HarnessOp]: /* each op's arguments as types: numbers, strings, "start" | "stop", [text], path's [`${number},${number}`, ...segments] */ };
export type TypedHarnessCommand = { readonly [K in HarnessOp]: { readonly op: K; readonly args: HarnessArgs[K] } }[HarnessOp];   // commands built in code, checked at compile time; each is a HarnessCommand
export interface ParsedScript { commands: HarnessCommand[]; warnings: string[]; errors: string[]; script: string }   // commands empty and script '' on any error; a script without errors has at least one command
export function parseScript(script: string): ParsedScript;   // validates before the 30 s build/run; script is the canonical text to send; anything but a string is one error
export function formatScript(commands: readonly HarnessCommand[]): string;   // throws TypeError (the package has no keel dependencies, so not result's invariant error) when the text would not parse back to the same commands
export interface PathMark { readonly command: number; readonly kind: 'shot' | 'tree'; readonly at: number; readonly name: string }
export function pathMarks(commands: readonly HarnessCommand[]): PathMark[];   // the attachments a path takes, named and ordered as the runner does
```
- **Rules**:
  - Commands are separated by ` ; ` and words by spaces. Extra spaces are accepted; a `;` without a space on each side, line breaks, tabs and other control characters are errors, so the raw text and the canonical `script` run the same. A text argument cannot contain `;`. Extra words after a fixed-arity command are errors.
  - Numbers are plain decimals with at most 6 decimal places, inside fixed ranges: coordinates -10000 to 10000, distances 0 to 10000, durations and path mark times 0 to 600 s, velocity above 0 up to 100000. Anything else is refused; a valid number is written in its plain form in `script` (`010` as `10`, `-0` as `0`), inside a path's tokens too. These bounds are chosen limits, not measurements.
  - shot and tree names are `[A-Za-z0-9][A-Za-z0-9._-]{0,99}`; bundle ids are reverse-DNS with at least two segments. A shot or tree name starting `path-` or `pathtree-` warns, because the runner names path marks so, and so does a name with a dot, because XCTest keeps the part after the last dot apart as a file extension. Path marks are named `path-<command>-<mark>-at<ms>ms` (`pathtree-...` for a tree) with the time in whole milliseconds, numbered by time with shots before trees at the same time; `pathMarks` gives the names.
  - A `guard`, or input under a guard, naming another app than the one `home`, `activate`, `launch` or `clock` just made frontmost is an error: the runner would abort there. `guard com.apple.springboard` allows input on the home screen. Warnings: activate or launch not followed by a guard, input with no guard in effect, a repeated shot or tree name, an empty command.
  - The bundle prefix and the team have no default anywhere in the sources.
- **Depends on**: nothing in keel. It uses Swift, Python 3.12 or later through uv (numpy, scipy and pillow pinned), and a minimal TypeScript entry.
- **Injected seams**: the bundle prefix and the team, taken from `<config>/drive.json` at setup and passed to xcodegen as `MEASURE_BUNDLE_PREFIX` and `MEASURE_TEAM`; neither has a default. xcodegen leaves an unset variable empty, so the host target's first build step stops the build when the bundle id starts with `.`, or when the team is empty and the build is signed. A consumer applies `harness.dir` from drive.json as an override of `HARNESS_DIR`; the package reads no config. The build cache goes under `<cache>/measure-harness/`, and run artifacts go to scratch. Nothing is generated inside the installed package: analyze.py refuses output folders inside it.
- **Conformance kit**: parseScript tables cover every command (valid, one argument too many, one missing), numbers the runner would crash on (outside the stated ranges, or more than 6 decimal places), `;` without a space on each side, line breaks and tabs, a script of only separators, a space the runner's grapheme-cluster word split would join with the character next to it, path segments, the guard warnings (a missing guard after activate or launch, input with no guard in effect; a guard on another app right after activate or launch is only the error, not also a warning), the warnings on 0 s motions and paths over 600 s, parsing in linear time on long runs of spaces and the guards certain to abort (a guard on another app than the one `home`, `activate`, `launch` or `clock` just made frontmost). The canonical `script` re-parses to the same commands. parseScript answers anything but a string with one error; formatScript refuses malformed commands and names the command and argument (text with `;` or extra spaces, a number given as a string). Tests read the runner's Swift `case` labels and path segments and hold the parser's lists equal to them, and hold the clock tile's geometry in analyze.py equal to the host app's. An assets test refuses home paths, device identifiers, a literal team and any literal bundle id or prefix in the sources. analyze.py is tested on synthetic frames for clock reading (including a partial sweep that sends a bracket-only decoder a ninth of the travel off, and a misread frame that must not shift later times), edge tracking and spring fit (a window from the first moving sample, which `fit` suggests; `nan` cells skipped as missing data, `inf` refused with its line; a fit pinned at the solver's limits refused; a warning with the onset time for a flat stretch before the motion; a window without movement, less than `--min-travel`, default 1 px, refused), a bar on a half pixel over a dark screen (not the tile's edge), the command-line argument checks, the folder lock against a second run and a failing tool's message, as a uv script with pinned dependencies (`uv run --script packages/measure-harness/test/analyze_test.py`), which CI runs as its own job. The Swift ScriptTests remain the executor. The calibration page's swipe velocity is null, not 0, when samples are further apart than its window.
- **Lineage**: the platform repository's `device-measure` skill (`measure.sh`, assets). Kept: the command vocabulary, a guard after activate, and the on-screen clock, because recorder timestamps drift. Fixed: there were two copies and an unbounded wait, outputs went to the cache, several input commands skipped the guard, the clock needed the bundle prefix to start, the clock decoder could choose the wrong left edge silently, and the analysis had no tests and unpinned dependencies. It now has one owner, a bounded run through ios-device, and validation before the expensive run. The skill's switch to `drive harness` belongs to drive-cli.
- **Not included**: turning the harness into the persistent device runner. That is revisited only after the WebDriverAgent runner is measured. Typing a `;`: the script language cannot carry one.

### browser

- **What it is**: The only browser package, for products and agents alike. The root covers channel resolution and the install probe, headless launch with presets and a closed switch set, and locked persistent profiles. It attaches over CDP without ever closing what it did not start. It also covers extensions, the recorder with a full request ledger, condition waits, shots, traces, measure and a shared browser. Subpaths add page triage, a request fence, PDF rendering, a PDF sidecar and the WebDriver. playwright-core is a peer. The local suite ran on 1.66.0 with its managed Chromium build.
- **Public surface** (root and small subpaths):
```ts
export type Channel = 'chromium' | 'chrome' | 'msedge';     // default: managed chromium at the keel-pinned revision
export type Engine = Pick<BrowserType, 'launch' | 'launchPersistentContext' | 'connectOverCDP'>;  // playwright-core chromium by default
export function probeInstall(o: { platform: string; env: Record<string, string>; exists(p: string): boolean }): Promise<InstallReport>;
export function resolveChannel(requested: Channel | undefined, available: readonly Channel[], prefer?: readonly Channel[]): Result<Channel, DriveFailure>; // never downgrades
export type PresetName = 'desktop' | 'laptop' | 'tablet' | 'phone' | 'phone-small'; export const PRESETS: Readonly<Record<PresetName, Preset>>;
export type Switch = 'autoplay' | 'mute' | 'offline-except-loopback';
export interface LaunchOptions { engine?: Engine; channel?: Channel; prefer?: readonly Channel[]; headed?: boolean; preset?: PresetName; colorScheme?: 'light' | 'dark';
  reducedMotion?: boolean; locale?: string; timezoneId?: string; switches?: readonly Switch[]; extensions?: readonly string[]; downloads?: { dir: string };
  cdpPort?: number | 'auto'; env: Record<string, string>; logger?: Logger; clock?: Clock; random?: Random }
export interface BrowserSession { context: BrowserContext; page: Page; recorder: Recorder; owned: boolean; cdpEndpoint?: string;
  readonly closeFailed?: boolean; extensionIds: Record<string, string>; findPage(match: (url: string) => boolean): Page | undefined; close(): Promise<void> } // not owned => detach only
export function launch(o: LaunchOptions): Promise<Result<BrowserSession, DriveFailure>>;
export function lockProfile(dir: string, o: { label?: string }): Result<LockHandle, DriveFailure>;   // file-lock; contended => PROFILE_LOCKED with holder
export function launchProfile(dir: string, o: LaunchOptions & { lock: LockHandle }): Promise<Result<BrowserSession, DriveFailure>>; // SingletonLock => PROFILE_LOCKED
export function killStragglers(dir: string, deps: { exec: Exec; clock: Clock }): Promise<number>;     // exact --user-data-dir match
export function attach(endpoint: string, o: { engine?: Engine; timeoutMs: number; pick?: (p: Page) => boolean }): Promise<Result<BrowserSession, DriveFailure>>;
export function extensionPage(s: BrowserSession, extensionDir: string, path: string): Promise<Result<Page, DriveFailure>>;
export function record(target: Page | BrowserContext, o?: { ignore?: readonly RegExp[] }): Recorder; // console, page errors, full ledger, URLs via redactUrl
export function waitFor(page: Page, c: Condition, o?: { timeoutMs?: number; recorder?: Recorder; clock?: Clock }): Promise<Result<void, DriveFailure>>;
export function shot(page: Page, o: { name: string; dir: string; fullPage?: boolean }): Promise<Artifact>;
export function measure(page: Page, at: readonly Locator[], o?: { expect?: readonly Condition[]; probes?: readonly string[]; clock?: Clock; recorder?: Recorder }): Promise<Result<Measurement[], DriveFailure>>;
export function startTrace(ctx: BrowserContext, o: { dir: string; name: string }): Promise<{ stop(): Promise<Artifact> }>;  // 0600; Cookie, Set-Cookie, Authorization via redactHeaders
export function networkSettledMs(e: readonly RequestEntry[], quietMs: number): number | undefined; export function parseServerTiming(h: string): ServerTiming[];
export function snapshot(page: Page): Promise<PageSnapshot | undefined>;   // undefined mid-navigation
export function sharedBrowser(o: LaunchOptions & { pool: ResourcePool<Browser> }): { get(): Promise<Result<Browser, DriveFailure>>; close(): Promise<void> };
export function hasGuiSession(env: Record<string, string>): boolean;
export const BrowserFailures: Failures<{ pdf_timeout: {}; too_large: {}; render_failed: {}; busy: {}; aborted: {}; closed: {} }>;
export type BrowserFailure = FailureOf<typeof BrowserFailures>;
// ./detect (neutral) PageState 'ok'|'unavailable'|'gone'|'unknown'; Detector; classifyPage(s, detectors)   // detectors are supplied by the app
// ./fence  createFence({ allowHosts?, forbidden: UrlRule[] }, { clock, onBlocked(hit) }): Fence { install(target): Promise<() => Promise<void>>; hits }
// ./pdf    launchPdfRenderer({ launch | shared, maxConcurrent, maxQueued, closeTimeoutMs, logger }): Promise<PdfRenderer>
//          PdfRenderer.pdf(r: PdfRequest, signal): Promise<Result<{ pdf: Uint8Array; pages?: number; blockedRequests: number; ms: number }, BrowserFailure>>
//          PdfRequest { html; css?; paper: 'css' | { format: 'A4' | 'Letter'; margin }; footer?; locale; timeZone; timeoutMs; maxBytes }; inlineCss; countPdfPages
// ./pdf-sidecar  SIDECAR_PROTOCOL, encodeFrame, createFrameReader, serveRenderer, connectRenderer; bins keel-pdf-serve, keel-pdf-health, keel-pdf-relay
// ./driver WebDriver implements Driver { static start(o: LaunchOptions & { url?: string; scratch: string; owner: Supervisor }); static from(s, scratch) }
// ./testing: pageContract, describePageConformance (vitestApi only)   ./testing/page: FakePage
```
- **Depends on**: drive, proc, file-lock, base (including ./pool and ./paths), result, log (including ./redact), zod; contract-kit in ./testing only. playwright-core is a peer.
- **Injected seams**: Engine; Exec for stragglers; Clock and Random; Logger; env; the Detector list; FenceRules.
- **Conformance kit**: `pageContract` runs the same cases against FakePage and against headless chromium (opt-in, vitest only), so FakePage stays faithful. The opt-in suite also runs drive's `driverContract` against WebDriver on a fixture page with one fixture extension. Pure tests cover channel selection, install probing, switch arguments, process matching, timing, page classification and framing. Set `KEEL_BROWSER_TEST=1` for Chromium. The gated suite exercises supervisor cleanup, CDP detach, profile contention, extension panels, a routed fixture, trace redaction, offline printing, output size, deadline, abort, busy, close-timeout recovery with concurrent callers, health and printing over the Unix socket.
- **Capture**: The trace is mode-0600 JSON with a request ledger, logs and allowlisted header metadata. It excludes payloads and credential headers. The ledger records epoch milliseconds and response body bytes. `Recorder.flush()` awaits pending size reads. `networkSettledMs` returns the epoch of the last completion plus the quiet interval.
- **Ownership**: WebDriver.start verifies Chromium’s process group with CDP and proc before making a supervisor claim. WebDriver.from uses the session’s existing ownership. Pinch is outside web capabilities. The host resolver switch and Playwright route fence are separate controls, each limited to the traffic it sees.
- **Printing**: Each job gets a fresh offline context, with scripts and service workers disabled. The count includes aborted routes and suppressed external resource references. The footer uses CSS page counters with a lower bound. The sidecar frames UTF-8 JSON with a four-byte big-endian size. The server and client limits are documented in the package README.
- **Lineage**:
  - Designed new: channel only, never executablePath; no downgrade; DISPLAY_UNAVAILABLE; close never masks the caller's error; a timer-free pool (base/pool); downloads through the profile. The channel preference is a parameter.
  - Designed new: a profile already in use gives PROFILE_LOCKED, and killStragglers matches the exact `--user-data-dir`. The lock is file-lock.
  - leeway uat `lib.mjs` and mobile-code-research `desktop/capture/capture.mjs`: keeps attach over CDP picking a tab. Fixed: hard-coded ports and cache paths.
  - leeway `uat-v03/stage.mjs`, `uat-v02/popup.mjs`: keeps the persistent chromium with an unpacked extension, autoplay, mute, loopback-only host resolution, the extension id read from the worker URL, and the popup page. Fixed: raw args become `extensions`, the switch set and `extensionPage`.
  - Designed new: page measurement takes sizes from Playwright events (CDP misses workers), network-settled time and Server-Timing. Median and report comparison are left to the caller.
  - Designed new: page triage matches on page structure, never on titles, and reports unavailable and gone as separate states through detectors the app supplies.
  - timetracking `src/pdf/browser.ts`, `render.ts`: keep a fresh offline script-less context per print, counted aborts, race-safe relaunch, the close timeout, `@page` paper, and the `load`, preferCSSPageSize and printBackground defaults. Fixed: locale, margins and strings become request fields, and the private queue becomes base createLimiter.
  - Designed new: the PDF sidecar serves the renderer over a framed unix socket, with relay and health bins.
  - nestfinder drive-pages `record()`: becomes the Recorder.
- **Not included**:
  - HAR and WebSocket capture, and a Python twin: research tooling.
  - An approval-liftable fence tier: no consumer needs one.
  - Chart drawing and templating in PDFs: the caller builds the document.
  - The request ledger's entry type: `RequestEntry` is drive's, because `Driver.requests` returns it. The Recorder and `networkSettledMs` import it.

### drive-cli

[Package guide](../../packages/drive-cli/README.md). The installed command supports web sessions, checks, measurements, scripts, leases, status and offline harness analysis. Physical iOS sessions use the optional ios-device peer. Add peers for ios-sim and android as each ships. These commands discover the adapter lazily. Physical commands require a proc lease before discovery. Each adapter supplies driveCommand(command, env). Harness setup, calibration and device runs depend on ios-device. Session metadata comes from the supervisor via its private socket. A script reports recording coverage for the CLI page only.

- **What it is**: The `drive` command and its Python helper. It runs named live sessions held by a proc Supervisor, and one-shots that tear down in-process. `drive run` covers Node and Python scripts with guaranteed teardown, and the CLI also has claim and release, doctor and status. Targets are optional dependencies loaded lazily, so `drive sim` never loads playwright-core and the web part ships before the device targets. Because the device-target edges are optional, they do not constrain drive-cli's wave: drive-cli stays in wave 6 while ios-device, ios-sim and android land in waves 7 to 9. Every example in the guidance runs through `main(argv)` against FakeDriver in CI.
- **Public surface**:
```ts
export function main(argv: string[], env: Record<string, string>): Promise<number>;
export interface SessionFile { name: string; kind: TargetKind; supervisorPid: number; socket: string; scratch: string; cdpEndpoint?: string; serverUrl?: string; startedAt: number }
export function listSessions(stateDir: string): Promise<SessionFile[]>;   // <state>/drive/sessions
// keel_drive.py (stdlib only): cdp_endpoint(), scratch_path(name)  — reads KEEL_DRIVE_CDP / KEEL_DRIVE_SCRATCH
```
```text
drive doctor [web|sim|phone|android] [--fix]       --fix web installs only the pinned chromium revision
drive claim ALIAS --minutes N --reason TEXT   drive release ALIAS
drive web start [URL] [--as N] [--preset P] [--profile DIR] [--extension DIR...] [--switch S...] [--attach EP] [--serve CFG] [--headed]
drive sim start [--url U | --app B [--arg A...]] [--device N] [--runtime R] [--as N] [--keep] [--ttl MIN] [--calibrate-at css:X,Y]
drive phone build-runner | start | runner start|stop|status [--shared --reason T] | install | uninstall | launch | terminate | copy-to | copy-from | record
drive android start | install APK [--reinstall] | grant PKG PERM... | shell -- CMD... | settings-append NS KEY VALUE
drive open|tap|drag|pinch|type|key|scroll|wait|shot|tree|measure|logs|requests|eval|trace ... [--on NAME]   drive keyboard map|reset  drive predict
drive state | stop [--on N | --mine] | status [--fix]
drive check URL [--preset P...] [--dark] [--wait C] [--serve CFG] [--no-fail] [--allow-remote]
drive measure --url URL LOC... [--expect C...]   drive run SCRIPT.(mjs|ts|py) [--url U | --on S] -- ARGS
drive harness setup | run NAME 'SCRIPT' | calibrate | analyze clock|track|fit
```
- **Depends on**: drive, proc and browser; ios-device, ios-sim, android and measure-harness (optional, lazy).
- **Injected seams**: the session socket (unix, 0600) between CLI calls and the supervisor; `KEEL_DRIVE_CDP` and `KEEL_DRIVE_SCRATCH` for `drive run` children; `<config>/drive.json` (read only); the examples corpus.
- **Conformance kit**: `main(argv)` tests against FakeDriver cover:
  - parsing, and the `--on` default (several sessions give USAGE);
  - envelopes and exit codes;
  - refusal of an output outside scratch, and a session verb given a URL failing with USAGE;
  - teardown when a `drive run` child is killed;
  - SERVER_EXITED with the log tail after a dev server dies;
  - an immediate exit 10 consent-required for a device verb with no lease.

  A keel_drive.py unit test is included.
- **Lineage**:
  - mobile-code `scripts/ios-sim/cli.mjs`: keeps both modes, the TTL per command and try/always-close. Fixed: divergent CLIs with emoji output and project verbs become one CLI with explicit one-shot verbs.
  - mobile-code `scripts/shell-screenshot-smoke.mjs`: keeps the refusal of non-loopback origins for seeding runs and the preset matrix, now `drive check`.
  - Playwright MCP sessions with raw-code calls: become `eval` and `drive run --on`.
- **Not included**:
  - A sleep verb.
  - Permission rules: those are plugin configuration.
  - The vendored layout and `tools/vendor.mjs`: keel publishes to public npm, so no vendored layout is needed.

For pages a Python client creates, call `keel_drive.record(page)` to collect a bounded list of console levels, page errors and response statuses without recording page content.

### ios-device

[Package guide](../../packages/ios-device/README.md). The CLI binds the lease to the owner process and holder. The driver validates the current lease generation at startup and again before input. Shared mode never overrides an external lease. A proc group leader watches the supervisor IPC channel. The runner has a second host deadline at lease expiry, capped at one day.

- **What it is**: Physical iOS device sessions. It discovers devices from devicectl JSON and looks the tunnel address up on every call. It refuses to start without a lease held by the calling session (exit 10 consent-required, no waiting), and reports RUNNER_SHARED when an external lease is active. The persistent runner is WebDriverAgent behind the Runner seam. build-runner runs separately in the GUI domain. Shutdown goes through the runner's endpoint, then the owned pid, then verification. Screenshots always use CoreDevice capture. Owner states (passcode, lock, trust, developer mode, signing that needs the desktop session, unknown stall) are classified while output streams.
- **Public surface**:
```ts
export interface IosDevice { udid: string; name: string; os: string; transport: 'wired' | 'network'; available: boolean }
export function listDevices(exec: Exec): Promise<Result<IosDevice[], DriveFailure>>;
export function resolveDevice(all: readonly IosDevice[], want?: { udid?: string; alias?: string }, aliases?: Record<string, string>): Result<IosDevice, DriveFailure>;
export function tunnelAddress(exec: Exec, udid: string): Promise<Result<string, DriveFailure>>;   // every call
export function classifyDevicectl(r: { code: number; stdout: string; stderr: string }): DriveFailure | undefined;
export function classifyRunnerLine(line: string): { needsOwner: NeedsOwnerReason } | { ready: true } | undefined;  // fixtures per Xcode version
export interface Runner { status(addr: string): Promise<'ready' | 'down'>;
  start(o: { udid: string; lease: Lease; stateDir: string; owner: Supervisor<ResourceType> | 'detached'; timeoutMs: number }): Promise<Result<{ adopted: boolean }, DriveFailure>>;
  stop(o: { udid: string }): Promise<Result<void, DriveFailure>>; tap(p: Point, holdMs?: number): …; drag(a: Point, b: Point, o): …; pinch(c: Point, s: number, ms?: number): …;
  typeText(t: string, replace?: boolean): …; tree(): …A11yNode; activate(bundle: string): …; home(): …; frontmost(): … }
export function wdaRunner(cfg: { project: string; derivedData: string; port?: number; exec: Exec; env: Record<string, string> }): Runner;
export interface GuiLauncher { run(cmd: string, args: string[], o: { timeoutMs: number; onLine(l: string): 'continue' | 'abort' }): Promise<Result<ExecOutput, DriveFailure>> }
export function buildRunner(cfg: BuildRunnerConfig, exec: Exec, gui: GuiLauncher): Promise<Result<BuildReport, DriveFailure>>;
export function capture(exec: Exec, udid: string, o: { kind: 'screenshot' | 'recording'; dest: string; seconds?: number }): Promise<Result<Artifact, DriveFailure>>;
export class IosDeviceDriver implements Driver {
  static start(o: { lease: Lease; stateDir: string; runner: Runner; app?: AppLaunch; owner: Supervisor<ResourceType> | 'detached'; scratch: string; exec: Exec }): Promise<Result<IosDeviceDriver, DriveFailure>>;
  install(p: string): …; uninstall(bundle: string): …; terminate(pid: number): …; copyTo(o: CopySpec): …; copyFrom(o: CopySpec): …Artifact; record(s: number): …Artifact }
export function harnessSetup(o: HarnessSetup, gui: GuiLauncher): Promise<Result<BuildReport, DriveFailure>>;
export function harnessRun(o: HarnessSetup & { name: string; script: string; lease: Lease; stateDir: string; scratch: string }, gui: GuiLauncher): Promise<Result<Artifact[], DriveFailure>>;
export function appiumCaps(base: Record<string, Json>, addr: string, port?: number): Record<string, Json>;
export const runnerStopper: Stopper;   // registered for 'runner'
// ./testing: runnerContract, describeRunnerConformance, guiLauncherContract, describeGuiLauncherConformance   ./testing/runner: FakeRunner   ./testing/gui-launcher: FakeGuiLauncher
```
- **Depends on**: drive, proc, measure-harness, base, result, log; contract-kit in ./testing only.
- **Injected seams**: Runner, GuiLauncher, Exec, leases from proc/lease (an external lease marks a runner that another tool drives), and machine config (aliases, team, runner paths, base caps).
- **Conformance kit**: `runnerContract` checks that stop calls the endpoint before kill and verifies, and that an adopted runner is left running and reported. devicectl fixtures cover none, one, two or simulators mixed in. Runner log fixtures per Xcode version cover passcode, automation-mode timeout, errSecInternalComponent, trust prompt, and an unknown stall becoming unknown-device-prompt. `driverContract` asserts that shot goes through capture. Start is refused without a lease and with an external lease.
- **Lineage**:
  - The platform repository's runner start script: keeps the tunnel lookup per run, reuse when `/status` is ready, the detached test-without-building and `/wda/shutdown` before kill. Fixed: hard-coded identifiers, awk scraping, a blind 90 s poll and no lease. It is replaced by `drive phone runner start|stop|status --shared`.
  - legato `scripts/device/native-control.sh`, `ctl.sh`: keeps CoreDevice capture, points rather than pixels, hold, swipe-with-hold, press-then-slide, launch with `--terminate-existing` returning the pid, and both execution allowances. Fixed: about 30 s per action becomes a persistent runner.
  - the platform repository's device-measure `measure.sh`: keeps GUI-domain build and run. Fixed: an unbounded gui_run becomes a bounded GuiLauncher.
- **Not included**:
  - Safari inspection on a physical iPhone, until a measured need.
  - Service installers for the runner or Appium, and device identities: these are machine configuration.

### ios-sim

- **What it is**: The iOS Simulator driver.
  - **Devices:** it picks the newest runtime with Pro models first, never "whatever is booted". It boots and shuts down through proc resource claims with holders, and shuts a simulator down only if drive booted it and its last holder releases it.
  - **Web content:** it binds ios_webkit_debug_proxy to the simulator's own inspector socket, with usbmux isolated.
  - **Taps:** calibrated HID touch-down/up with aim and landing verdicts.
  - **Typing:** the native setter, or real system-keyboard keys.
  - **Keyboard:** `keyboard=up` requires an on-screen frame and, on web content, a shrunk visual viewport.
- **Public surface**:
```ts
export function listDevices(exec: Exec): Promise<Result<SimDevice[], DriveFailure>>;
export function pickDevice(all: readonly SimDevice[], want?: { name?: string; runtime?: string }): Result<SimDevice, DriveFailure>;
export function bootPlan(state: string): { boot: boolean; startedByUs: boolean };
export function ensureSoftwareKeyboardPref(exec: Exec): Promise<'ok' | 'changed-needs-relaunch'>;
export function pickAxe(c: readonly { path: string; version: string }[]): { path: string; version: string };
export function inspectorSocket(lsofU: string, udid: string): string | undefined; export function proxyEnv(socket: string): Record<string, string>;
export class Rdp { static connect(o: { port: number; target: ProxyTarget; transport?: RdpTransport }): Promise<Result<Rdp, DriveFailure>>; eval<T>(expr: string): Promise<Result<T, DriveFailure>>; close(): void }
export function calibrationPoint(v: VisualViewport, prev: Calibration | null, override?: Point): Point;
export function calibrationFrom(key: string, touched: Point, seen: { clientX: number; clientY: number }): Calibration;
export function toScreen(client: Point, cal: Calibration): Point;
export function aimVerdict(sel: string, aim: TapAim): Verdict; export function tapVerdict(sel: string, aimed: Point, seen: TapSeen | null): Verdict;
export function keyboardUp(i: { layoutFrame?: Rect; screen: Size; vvShrank?: boolean; webContent: boolean }): { up: boolean; why: string };
export function parseKeyboard(tree: AxNode): KeyboardMap | null; export function planKeys(text: string, map: KeyboardMap): KeyTap[];
export class SimDriver implements Driver {
  static start(o: { device?: { name?: string; runtime?: string; udid?: string }; url?: string; app?: { bundle: string; args?: string[] };
    owner: Supervisor<ResourceType>; scratch: string; exec: Exec; calibrateAt?: Point }): Promise<Result<SimDriver, DriveFailure>>;
  keyboardMap(): …; predict(pick: number | string): …; resetKeyboard(o?: { learning?: boolean; force?: boolean }): …;
  install(appPath: string): …; copyTo(o: CopySpec): …; copyFrom(o: CopySpec): …Artifact }
export const simStopper: Stopper;   // registered for 'sim'
// ./testing: rdpContract, describeRdpConformance   ./testing/rdp: FakeRdp
```
- **Depends on**: drive, proc, base, result, log; contract-kit in ./testing only.
- **Injected seams**: Exec (simctl, axe, defaults, lsof); the Rdp transport; the 'sim' resource claim with a holder child naming the UDID; the default device and runtime from machine config.
- **Conformance kit**: fixtures cover `simctl list -j` (several runtimes, a stale booted device), `lsof -U` and axe candidates. Keyboard trees cover all four layers and the off-screen iOS 26.5 tree, which must fail keyboard=up. Calibration, aim and tap tables include a native-select case left unverified. FakeRdp covers the native setter against contenteditable. `driverContract` runs with the fakes, and the shared-simulator holder table is included.
- **Lineage**:
  - Designed new: per-viewport calibration, aim and tap verdicts, isPageTarget, bootPlan, the inspector socket found through lsof, USBMUXD isolation, and `axe touch --down --up`, with no welded default device, runtime or ports.
  - mobile-code `scripts/ios-sim/lib` (`keyboard.mjs`, `sim.mjs`, `rdp.mjs`) and the ios-sim-verify skill: keep the ConnectHardwareKeyboard pref, structural key resolution, keys and predict, the highest axe version, and learned-data reset. Fixed: the fixed +59 offset, `opensafari serve` and emoji output.
- **Not included**: the project stacks, which become project scripts on proc/service.

### android

- **What it is**: An Android v1 sized to observed use (install, shell, grant, logcat). It resolves exactly one device, including wireless serials. Install gives a signature-mismatch hint, and reinstall is an explicit flag because it drops data. It also covers launch, a leased and redacted shell, grant, appending to settings lists, screencap, logcat since a mark, and key events. Like ios-device, it refuses to start without a lease held by the calling session.
- **Public surface**:
```ts
export interface AndroidDevice { serial: string; model: string; state: 'device' | 'unauthorized' | 'offline'; network: boolean }
export function listDevices(exec: Exec): Promise<Result<AndroidDevice[], DriveFailure>>;   // unauthorized => NEEDS_OWNER trust-prompt
export function resolveDevice(all: readonly AndroidDevice[], want?: { serial?: string; alias?: string }, aliases?: Record<string, string>): Result<AndroidDevice, DriveFailure>;
export function classifyInstall(out: string): DriveFailure | undefined;   // UPDATE_INCOMPATIBLE => hint --reinstall
export function appendToList(existing: string, value: string, sep?: string): string;
export class AndroidDriver implements Driver {   // capabilities: open, key, wait(frontmost), shot, logs
  static start(o: { lease: Lease; device?: { serial?: string; alias?: string }; app?: string; owner: Supervisor<ResourceType>; scratch: string; exec: Exec }): Promise<Result<AndroidDriver, DriveFailure>>;
  install(apk: string, o?: { reinstall?: boolean }): …; grant(pkg: string, perms: readonly string[]): …{ granted: string[]; refused: string[] };
  shell(args: readonly string[]): …{ code: number; out: string };   settingsAppend(ns: 'secure' | 'global' | 'system', key: string, value: string): … }
export const androidStopper: Stopper;   // releases holds; never uninstalls
```
- **Depends on**: drive, proc, base, result, log; contract-kit (dev), for the `api` its `driverContract` run takes.
- **Injected seams**: Exec for adb; leases from proc/lease; aliases from machine config.
- **Conformance kit**: adb fixtures cover none, unauthorized, two devices and an offline network serial. Install-output fixtures and an appendToList table are included. `driverContract` with fakeExec checks that unsupported verbs are refused correctly.
- **Lineage**:
  - Designed new. It includes a get-state precheck, the signature hint, granted and refused reporting, appending to secure settings while keeping existing entries, and a reconnect hint for a wireless serial, with no hard-coded serial or package.
- **Not included**: emulator lifecycle, and tap, type, drag and the uiautomator tree. All are UNSUPPORTED until a consumer switches.

## Vocabulary shared with other domains

**Defined here.**
- drive: `Driver`, `TargetKind`, `Verb`, `Locator`, `Condition`, `Point`, `DriveFailures`/`DriveFailure`/`DriveErrorCode`, `EXIT`, `exitOf`, `exitOfFailure`, `NeedsOwnerReason`, `ResourceType`, `Envelope`/`envelopeSchema` (the only wire form besides result/http ErrorBody), `toEnvelope`, `pollUntil`, `Artifact`, `A11yNode`, `Measurement`, `LogEntry`, `RequestEntry`, `SessionState`, `TeardownReport`, `MachineConfig`/`machineConfigSchema`, `driverContract`, FakeDriver. proc imports `TeardownReport` instead of declaring its own, and browser's Recorder fills `RequestEntry`.
- proc: `Exec`, `boundedExec`, `spawnGroup` (with `extraFds`), `SpawnGroup`, `killGroup`, `runBounded`, `Claim<T>`, `Stopper`, `Holders`, `TeardownAction`, `TeardownDeps`, `Supervisor`, `LaunchSpec`, `inProcessOwner`, `Lease`, `LaunchConfig`, `startService`, `ProcFailures`/`ProcFailure`. agent-stdio's Node Spawner uses spawnGroup (with extraFds for credentials) and killGroup, test-gate takes `spawn?: SpawnGroup` and runs git through `boundedExec`, pg-test's Docker runner runs on `boundedExec`, and git runners in products use runBounded.
- browser: `BrowserSession`, `LaunchOptions`, `Channel`, `Switch`, `Engine`, `Recorder`, `PageState`, `Detector`, `Fence`, `PdfRenderer`, `PdfRequest`, `BrowserFailures`/`BrowserFailure`, FakePage. timetracking uses ./pdf and ./pdf-sidecar.
- measure-harness: `HarnessCommand`, `TypedHarnessCommand`, `HarnessArgs`, `HarnessOp`, `HARNESS_OPS`, `ParsedScript`, `parseScript`, `formatScript`, `pathMarks`, `PathMark`, `HARNESS`, for on-device measurements. ios-device sends only `ParsedScript.script` to the runner.

**Imported.**
- base: `Clock`, `systemClock`, `Random`, `randomInt`, `Json`, `Cancel`, `every`, `sleep`, `withTimeout`, `createLimiter`, `errorCode`, `isPlainName`, ./pool `ResourcePool`, ./paths `keelPaths`, `KeelPaths`, `ensurePrivateDir`, `ownDir` and `keySegment`, and the fakes in ./testing/clock and ./testing/random.
- result: `Result`, `defineFailures`, `FailureOf`, `InvariantError`, and ./invariant `invariant` and `assertNever`.
- log: `Logger`, `Level`, `noopLogger`, and from ./redact `createRedactor`, `Redactor`, `redactUrl` and `redactHeaders`.
- file-lock: `acquire`, `tryAcquire`, `releaseByToken`, `Released`, `systemProbe`, `LockHandle`, `LockFailures`/`LockFailure`.
- file-store: `writeFileAtomic` and `writeFileAtomicSync`, for proc's 0600 session, holder and lease records.
- contract-kit: `defineContract`, `runContract`, `vitestApi`, `nodeTestApi`.
- zod 4 validates drive.json, envelopes, launch.json and sidecar frames.

**Paths.**
- `<config>/drive.json`.
- `<state>/drive/{sessions,holders,leases}`.
- `<cache>/measure-harness/`.
- `/tmp/keel-<uid>/`, only for a supervisor socket whose path under `<state>` would be too long for a unix socket.

Every keel release pins one playwright-core version for all browser-using bundles.

## Measurements before choices are final

- **Recording redaction.** The local Chromium fixture confirmed that the JSON trace omits Cookie, Set-Cookie, Authorization and query values. Child launch strips DEBUG and PWDEBUG. The calling process controls its own Playwright diagnostics. A built sidecar run returned three pages through the relay, with the footer text appearing only on page three when requested.
- **Python over CDP.** Check whether the session recorder sees pages a Python client creates. If it does not, keel_drive.py gets `record(page)`.
- **Physical iOS.** With Xcode 27.3 and iOS 26.7.3 over Wi-Fi the installed command started WDA, read state and the accessibility tree, tapped, dragged and verified typed input in an installed web app. Stop left the endpoint down and release ended the lease. A hidden home-screen icon may prevent a label tap. CoreDevice rejected screenshot capture with error 1001. The separate XCTest harness produced a PNG, a tree and a recording. Use an explicit harness shot on devices without CoreDevice capture. Xcode can end log lines with CRLF. Read both streams and recover missing completion markers from the action log. Keep system and user attachments in a per-run copy of the test specification.
- **WebDriverAgent typing and tree fidelity on the device.** If characters drop despite read-back, `keys` becomes the default for the system keyboard. The persistent-harness runner is revisited only if WebDriverAgent fails.
- **GUI-domain need.** Check whether harness run and runner start need the GUI launchd domain. A wrong choice shows up as signing-needs-desktop, not as a hang.
- **Held simulator on the process table.** Have `drive doctor sim` verify that a held simulator's holder shows `hold <type> <id>` in the process table.
- **drive's own suite (measured).** On a local development machine, Vitest runs drive's 210 tests in 10 files in about 315 to 350 ms wall time over three runs; the slowest single test takes about 27 ms. This covers only the contract, the grammar and FakeDriver. That run did not measure a browser, simulator or device.
- **proc timings (measured).** On a 10-core development machine running macOS under a load average of 4 to 23, scratch scripts run five times from source: spawnGroup returns in 1.0 to 1.6 ms; killGroup takes a TERM-honouring group (`sh -c "sleep 30 & sleep 30"`) to gone in 0.1 to 3.4 ms, and a group that ignores TERM to gone through KILL in 0.1 to 0.2 ms with a grace of 0; runBounded of `sh -c "echo hi"` takes 5.7 to 9.0 ms end to end; reading the own process group through ps takes 4.1 ms once and is cached. A Node start takes about 0.06 s bare and 0.11 to 0.14 s with keel sources imported, which is why the group leader uses Node built-ins only. Supervisor.start to ready takes 163 to 185 ms, a launch of `sleep 30` 92 to 104 ms, the cleanup of that session 60 to 66 ms, and a SIGKILL of the starting CLI to its launched process gone 55 to 62 ms. In 2 of 3 runs, an abort on the second line of `sh -c "echo a; echo b; sleep 30"` took the full 2 s grace, because the TERM landed while the shell forked; this is the case the single TERM and the KILL after the grace cover. The package suite runs 198 tests in 13 files; its real-process supervisor and service tests take 0.2 to 0.8 s each, because each starts real Node processes.
- **proc estimates and gaps.** These are estimates, not measurements: GROUP_POLL_MS 10, KILL_WAIT_MS 2000, DEFAULT_GRACE_MS 2000, DRAIN_MS 1000, EXEC_DEFAULT_TIMEOUT_MS 60000, DEFAULT_TAIL_LINES 50, SUPERVISOR_TICK_MS 15 s, SUPERVISOR_START_MS 10 s, STEP_TIMEOUT_MS 30 s, SERVICE_POLL_MS 100 ms, SERVICE_TIMEOUT_MS 30 s and LEASE_MUTEX_WAIT_MS 500. Linux is unmeasured: reading the own group from `/proc/self/stat`, `ps -o pgid=` from procps, the in-process leader's extra pipes, and whether `kill(-pgid, 0)` counts zombies. The built drive command exercises the supervisor and leader with a local service.
- **measure-harness checks (measured).** On the same development machine: the parser suite runs 214 tests in 2 files in about 0.13 s, and analyze.py's 18 synthetic-frame tests run in about 0.6 s with the uv cache warm, the slowest 0.15 s. Extracting PNG frames from a 10 s, 60 fps, phone-resolution H.264 test video took 14.3 s (1.43 s per video second), listing frame timestamps 2.9 s and probing the duration 0.03 s; analyze.py's ffmpeg and ffprobe limits (probe 60 s; extraction 60 s plus 30 s per video second; listing 60 s plus 6 s per video second; 1800 s when the video reports no duration) are about 20 times those. The unsigned simulator build checks compilation. The signed phone run is described above.
- **measure-harness device timings (earlier, not re-run).** Measured with the source tool before the move: a setup build of about 16 s, a run of about 25 s, a recording frame gap of 32 to 33 ms, and recorder timestamps drifting by a factor of 1.5 when idle. Repeat setup and run timings through ios-device.
- **Clock decoder on a real recording.** The decoder read 198 of 369 frames in one physical harness recording with a median gap of 32.7 ms. Its slack, the inside-the-tile threshold of 90 on red and blue (black, green and their blends count as inside), the anchor tolerance of a 27th of the travel and the sweep check are estimates tuned on those frames. Record the host app's specimen screen with the clock for at least 2 s on a light background, confirm the decoded frame times against the video's frame gap, and confirm the tile-edge anchor finds the real picture-in-picture window edge (shadow, rounded corners, letterboxing and the playback controls may differ from the synthetic tile).

## Decisions

- **Consent before controlling a physical iPhone or Android device** is a line in the chat: the agent says which device it will use and for what, then runs `drive claim` itself. No permission rule enforces it. The lease stays as coordination: exclusive use, expiry and handback between sessions. A background agent without a lease still exits 10.
- **Registry.** keel publishes to public npm under `@keel-kit`, so plugins and plugin-built products install drive-cli and browser without a token, and no vendoring tool is built.

## Open decisions

None for this domain.

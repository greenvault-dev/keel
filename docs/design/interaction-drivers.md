# Interaction drivers

This domain gives agents and products one way to drive a web browser, an iOS simulator, a physical iPhone and an Android device. It also covers stopping every process a run started. Four rules shape it. The pieces are split by job: `drive` holds the contract, `proc` owns processes, `browser` holds the browser mechanics, and the target packages are thin. Waits name an explicit condition and never sleep. Any state that needs the owner is reported at once with exit 10, never waited out. Nothing secret is printed. Agent guidance (skills, rules, when to ask) lives in the platform repository. keel holds only the mechanics.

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
export interface TeardownReport { items: readonly TeardownItem[]; complete: boolean }   // complete is false when any item failed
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

The scratch policy works like this. Artifacts go to `KEEL_DRIVE_SCRATCH`, else `<git root>/.claude/tmp/drive/<session>/`, else `<cache>/drive/scratch/<session>/`. `KEEL_DRIVE_SCRATCH` must be absolute and is used as given; a relative value is USAGE. The other two are created 0700. The git root is the nearest folder at or above the working directory that holds a `.git` folder or file. `scratchDir` returns the directory with symlinks resolved. A session name is one segment of letters, digits, `.`, `-` and `_`, and so is an artifact name. A name that already ends in the artifact's extension keeps it instead of gaining a second one. An output path outside scratch is refused, and there is no escape flag. `assertInScratch` checks a path after resolving `..` and symlinks, and follows a dangling symlink to its target, because a write through it creates the target. Machine identity lives in `<config>/drive.json`, which the CLI never writes. It holds device aliases, signing team and bundle prefix, runner and harness paths, the default simulator, preferred channels and base Appium caps. A missing file is an empty config; bad JSON or an unknown or invalid setting is USAGE naming the file and the field. `channels` stays a list of strings, because the channel names belong to browser. Human output shows device identifiers only as aliases: a device without one shows as `unaliased device`, or `unaliased device N` with its place in discovery order, with no part of its identifier, and the output tells the person to add an alias.

### proc

- **What it is**: Owns starting child processes and guarantees they stop. Processes, locks and directories are generic claims. Shared resources such as a simulator are claims with holder records kept machine-wide, so a resource another session still holds survives this session's stop. Adopted things are never stopped: a simulator the user booted, a shared runner, Appium, a user's dev server or an attached browser. proc depends on no device or driver concept, because `Claim` is generic over `ResourceType extends string`. It takes only `TeardownReport` from drive, so a session's close and proc's teardown report in one shape.
- **Public surface**:
```ts
// proc (node)
export interface Proc { pid: number; ppid: number; cmd: string }
export function parsePs(text: string): Proc[]; export function findOwnerPid(procs: readonly Proc[], selfPid: number): number | undefined;
export type Exec = (cmd: string, args: string[], o?: { timeoutMs?: number; env?: Record<string, string> }) => Promise<{ code: number; stdout: string; stderr: string }>;
export function spawnGroup(cmd: string, args: string[], o: { cwd?: string; env: Record<string, string>; stdio?: StdioSpec;
  extraFds?: readonly { fd: number; data: string }[] }): Result<Child, ProcFailure>;   // each fd >= 3 (else InvariantError); data is written, then the fd is closed
export type SpawnGroup = typeof spawnGroup;
export function killGroup(pgid: number, o: { graceMs: number; clock: Clock }): Promise<{ killed: boolean; escalated: boolean }>;
export function runBounded(cmd: string, args: string[], o: { timeoutMs: number; env: Record<string, string>; clock: Clock; signal?: AbortSignal;
  onLine?: (line: string) => 'continue' | 'abort' }): Promise<Result<{ code: number; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; tail: string[] }, ProcFailure>>;
export function boundedExec(deps: { clock: Clock; env: Record<string, string> }): Exec;
export type Claim<T extends string> = { kind: 'process'; name: string; pid: number; pgid: number; argvSig: string }
  | { kind: 'resource'; type: T; id: string; startedByUs: boolean } | { kind: 'lock'; path: string; token: string }
  | { kind: 'dir'; path: string; keepOnFailure: boolean };
export interface OwnedRecord<T extends string> { session: string; ownerPid: number; startedAt: number; lastTouch: number; ttlMs: number; keep: boolean; claims: Claim<T>[] }
export interface Stopper { stop(id: string): Promise<void>; isGone(id: string): Promise<boolean> }
export function createStopperRegistry<T extends string>(types: readonly T[]): { register(t: T, s: Stopper): void; get(t: T): Stopper | undefined };
export function teardownPlan<T extends string>(r: OwnedRecord<T>, live: { procs: Proc[]; otherHolders(t: T, id: string): string[] }): TeardownAction<T>[];
export function executePlan<T extends string>(plan: TeardownAction<T>[], deps: TeardownDeps<T>): Promise<TeardownReport>; // one failure never stops the rest
export function findOrphans<T extends string>(records: OwnedRecord<T>[], procs: Proc[]): TeardownAction<T>[];
export function watchdogVerdict(i: { record?: OwnedRecord<string>; ownerAlive: boolean; now: number; unreadable: boolean }): 'wait' | 'teardown' | 'exit';
export function inProcessOwner<T extends string>(deps: TeardownDeps<T>): { claim(c: Claim<T>): void; cleanup(): Promise<TeardownReport> };
export const ProcFailures: Failures<{ spawn_failed: {}; port_in_use: {}; server_not_up: {}; server_exited: {}; lease_held: {}; no_lease: {};
  state_unreadable: {}; aborted: {} }>;
export type ProcFailure = FailureOf<typeof ProcFailures>;
// ./supervisor
export class Supervisor<T extends string> { static start(o: { session: string; stateDir: string; ttlMs?: number; keep?: boolean; deps: SupervisorDeps<T> }): Promise<Result<Supervisor<T>, ProcFailure>>;
  static adopt(session: string, stateDir: string): Promise<Supervisor<T> | undefined>; launch(l: LaunchSpec): Promise<Result<{ pid: number }, ProcFailure>>;
  claim(c: Claim<T>): Promise<void>; touch(): Promise<void>; holdArgv(t: T, id: string): Promise<void>; request(r: SupervisorRequest): Promise<Json>;
  disarm(): Promise<void>; cleanup(): Promise<TeardownReport> }
// ./lease  (exclusive per device; state under the caller's stateDir)
export interface Lease { device: string; holder: string; reason: string; until: number; ownerPid?: number; external: boolean }
export function claimLease(o: { device: string; holder: string; minutes: number; reason: string; external?: boolean; stateDir: string; clock: Clock }): Promise<Result<Lease, ProcFailure>>;
export function currentLease(device: string, stateDir: string): Promise<Lease | undefined>; export function releaseLease(l: Lease, stateDir: string): Promise<void>;
// ./service
export function readLaunchConfig(projectDir: string, name?: string): Result<LaunchConfig, ProcFailure>;   // .claude/launch.json, incl. autoPort and program
export function startService(cfg: LaunchConfig, owner: Supervisor<string> | ReturnType<typeof inProcessOwner>, o?: { readyPath?: string; timeoutMs?: number }):
  Promise<Result<{ url: string; exited(): boolean; tail(): string[] }, ProcFailure>>;  // autoPort waits on the port actually bound
export function freePort(host?: string): Promise<number>;
// ./testing: stopperContract, describeStopperConformance   ./testing/exec: fakeExec (fixture-keyed)   ./testing/teardown: recordingTeardownDeps
```
- **Depends on**: base, result, log, drive (for `TeardownReport`), file-lock; contract-kit in ./testing only.
- **Injected seams**: Exec, Stopper (each device package registers one per ResourceType), TeardownDeps, the process-table supplier, Clock and logger. `stateDir` is passed in. drive-cli passes `<state>/drive/` for sessions, holders and leases.
- **Conformance kit**: `stopperContract` checks that stop is idempotent and that isGone is true after stop. Table tests cover teardownPlan, findOrphans, watchdogVerdict and findOwnerPid with ps and holder fixtures. A spawnGroup table case starts a child that reads each extra fd, sees EOF after the data, and finds the data in neither its argv nor its env. A shared-resource table checks the handover: A boots, B adopts, A stops and the resource passes to B, then B stops and it shuts down. Lifecycle tests cover keep, parent death, signals and a SIGKILLed CLI. Lease tests cover held, expired, stale owner and external holder. An autoPort fixture is included.
- **Lineage**:
  - Designed new: a detached IPC supervisor with a persistent group leader, bounded cleanup after a SIGKILLed CLI, and a second signal releasing the CLI. It is reusable rather than one-shot: claims are typed, sessions can be adopted by name, and one-shots get the lighter in-process owner.
  - mobile-code `scripts/ios-sim/lib/ownership.mjs`, `watchdog.mjs`: keeps the pure plan-and-execute model, the `claude` ancestor as owner, the TTL refreshed per call, an unreadable state file meaning wait, and port plus token ownership (never pkill). Fixed: the untyped `owned` object becomes the generic Claim, and holder records stop a peer's simulator from being shut down under it.
  - Designed new: a lease records its holder and start time and releases only its own record. Leases use file-lock for the atomic create.
  - legato `scripts/device/ctl.sh` run_bounded_tool and nestfinder drive-pages startStack: keep host deadlines in a private group, TERM then grace then KILL, the free-port check and the log tail. Fixed: one runBounded with line callbacks that abort early on an owner-only state.
  - mobile-code daemon git runner: its generic timeout and in-flight kill become runBounded. Worktree helpers stay product code.
- **Not included**:
  - Locks: file-lock owns them.
  - Server signals and drain: lifecycle owns them.
  - Supervisor exit codes and service installers: these are machine configuration.
  - Listener discovery via lsof and /proc: this is mobile-code product code.

The holder child started by `holdArgv` names the resource id on its argv, so the machine's simulator guard sees a held simulator as attached without any coupling. Live sessions are torn down on stop, on the owner's death, on the idle TTL (30 min, refreshed per call) and after a SIGKILLed CLI. `findOrphans` stops only orphans whose owner is dead. agent-stdio's Node Spawner uses spawnGroup (with extraFds for credentials) and killGroup; wrapping stays in agent-stdio's wrapSpawner. The timetracking git calls use runBounded when it adopts keel.

### measure-harness

- **What it is**: A leaf package of assets plus a pure script parser. It contains a signed XCTest host app and UI-test runner (xcodegen spec). The runner executes a command script: activate, guard, tap, press, drag, 60 Hz paths, pinch, shot, tree, frame and a picture-in-picture clock. The package also has the hand-calibration page and the video analysis (`analyze.py`: clock, track, fit). It runs the on-device measurements the design documents call for.
- **Public surface**:
```ts
export const HARNESS_DIR: string;          // Swift sources + project.yml; bundle prefix and team supplied at setup
export const CALIBRATION_PAGE_DIR: string; export const ANALYZE_PY: string;   // uv script
export type HarnessCommand = { op: 'activate'|'guard'|'tap'|'press'|'drag'|'path'|'pinch'|'shot'|'tree'|'frame'|'clock'; args: (string | number)[] };
export function parseScript(script: string): { commands: HarnessCommand[]; warnings: string[] }; // validates before the 30 s build/run
```
- **Depends on**: nothing in keel. It uses Swift, Python (uv) and a minimal TypeScript entry.
- **Injected seams**: the bundle prefix and the team, taken from `<config>/drive.json` at setup. The build cache goes under `<cache>/measure-harness/`, and run artifacts go to scratch.
- **Conformance kit**: parseScript tables cover every documented command, bad spacing around `;` and a missing guard after activate. analyze.py is tested on synthetic frames for clock reading and spring fit. The Swift ScriptTests remain the executor.
- **Lineage**: the platform repository's `device-measure` skill (`measure.sh`, assets). Kept: the command vocabulary, a guard after activate, and the on-screen clock, because recorder timestamps drift. Fixed: there were two copies and an unbounded wait, and outputs went to the cache. It now has one owner, a bounded run through ios-device, and validation before the expensive run.
- **Not included**: turning the harness into the persistent device runner. That is revisited only after the WebDriverAgent runner is measured.

### browser

- **What it is**: The only browser package, for products and agents alike. The root covers channel resolution and the install probe, headless launch with presets and a closed switch set, and locked persistent profiles. It attaches over CDP without ever closing what it did not start. It also covers extensions, the recorder with a full request ledger, condition waits, shots, traces, measure and a shared browser. Subpaths add page triage, a request fence, PDF rendering, a PDF sidecar and the WebDriver. playwright-core is a peer with a tested range.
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
  cdpPort?: number | 'auto'; env: Record<string, string>; logger?: Logger }
export interface BrowserSession { context: BrowserContext; page: Page; recorder: Recorder; owned: boolean; cdpEndpoint?: string;
  extensionIds: Record<string, string>; findPage(match: (url: string) => boolean): Page | undefined; close(): Promise<void> } // not owned => detach only
export function launch(o: LaunchOptions): Promise<Result<BrowserSession, DriveFailure>>;
export function lockProfile(dir: string, o: { label?: string }): Result<LockHandle, DriveFailure>;   // file-lock; contended => PROFILE_LOCKED with holder
export function launchProfile(dir: string, o: LaunchOptions & { lock: LockHandle }): Promise<Result<BrowserSession, DriveFailure>>; // SingletonLock => PROFILE_LOCKED
export function killStragglers(dir: string, deps: { exec: Exec; clock: Clock }): Promise<number>;     // exact --user-data-dir match
export function attach(endpoint: string, o: { engine?: Engine; timeoutMs: number; pick?: (p: Page) => boolean }): Promise<Result<BrowserSession, DriveFailure>>;
export function extensionPage(s: BrowserSession, extensionDir: string, path: string): Promise<Result<Page, DriveFailure>>;
export function record(target: Page | BrowserContext, o?: { ignore?: readonly RegExp[] }): Recorder; // console, page errors, full ledger, URLs via redactUrl
export function waitFor(page: Page, c: Condition, o?: { timeoutMs?: number; recorder?: Recorder }): Promise<Result<void, DriveFailure>>;
export function shot(page: Page, o: { name: string; dir: string; fullPage?: boolean }): Promise<Artifact>;
export function measure(page: Page, at: readonly Locator[], o?: { expect?: readonly Condition[]; probes?: readonly string[] }): Promise<Result<Measurement[], DriveFailure>>;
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
- **Injected seams**: Engine; Exec for stragglers; Clock and Random; Logger; env; the Detector list; FenceRules; `release` for profile hand-off.
- **Conformance kit**: `pageContract` runs the same cases against FakePage and against headless chromium (opt-in, vitest only), so FakePage stays faithful. The opt-in suite also runs drive's `driverContract` against WebDriver on a fixture page with one fixture extension. Pure tables cover resolveChannel, the probe table on a fake filesystem, switches to args, waitFor message format, networkSettledMs, parseServerTiming, classifyPage fixtures, and the fence on a fake route. The ./pdf gated suite checks that external img, script, file:, iframe and service-worker requests are blocked and counted. It also covers deadline, abort, busy, close-timeout relaunch, a single relaunch for two callers, footers from a given page, and sidecar framing, health and relay.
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
  - Agent-facing tools for any one website: application code.

### drive-cli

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

Live UAT uses drive sessions. In the desktop app the preview tools stay first for the project's own server, and the Playwright MCP stays installed for one release cycle. If the `drive run` recorder cannot see pages a Python client creates, the report says it covers only the CLI's own pages, and keel_drive.py gains a `record(page)` helper.

### ios-device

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
  start(o: { udid: string; owner: Supervisor<ResourceType> | 'detached'; timeoutMs: number }): Promise<Result<{ adopted: boolean }, DriveFailure>>;
  stop(o: { udid: string }): Promise<Result<void, DriveFailure>>; tap(p: Point, holdMs?: number): …; drag(a: Point, b: Point, o): …; pinch(c: Point, s: number, ms?: number): …;
  typeText(t: string): …; tree(): …AxNode; activate(bundle: string): …; home(): … }
export function wdaRunner(cfg: { project: string; derivedData: string; port?: number }): Runner;
export interface GuiLauncher { run(cmd: string, args: string[], o: { timeoutMs: number; onLine(l: string): 'continue' | 'abort' }): Promise<Result<RunOutcome, DriveFailure>> }
export function buildRunner(cfg: BuildRunnerConfig, exec: Exec, gui: GuiLauncher): Promise<Result<BuildReport, DriveFailure>>;
export function capture(exec: Exec, udid: string, o: { kind: 'screenshot' | 'recording'; dest: string; seconds?: number }): Promise<Result<Artifact, DriveFailure>>;
export class IosDeviceDriver implements Driver {
  static start(o: { lease: Lease; runner: Runner; app?: AppLaunch; owner: Supervisor<ResourceType>; scratch: string; exec: Exec }): Promise<Result<IosDeviceDriver, DriveFailure>>;
  install(p: string): …; uninstall(bundle: string): …; terminate(pid: number): …; copyTo(o: CopySpec): …; copyFrom(o: CopySpec): …Artifact; record(s: number): …Artifact }
export function harnessSetup(o: HarnessSetup, gui: GuiLauncher): Promise<Result<BuildReport, DriveFailure>>;
export function harnessRun(o: { name: string; script: string; lease: Lease; scratch: string }, gui: GuiLauncher): Promise<Result<Artifact[], DriveFailure>>;
export function appiumCaps(base: Record<string, Json>, addr: string, port?: number): Record<string, Json>;
export const runnerStopper: Stopper;   // registered for 'runner'
// ./testing: runnerContract, describeRunnerConformance   ./testing/runner: FakeRunner   ./testing/gui-launcher: FakeGuiLauncher
```
- **Depends on**: drive, proc, measure-harness, base, result, log; contract-kit in ./testing only.
- **Injected seams**: Runner, GuiLauncher, Exec, leases from proc/lease (an external lease marks remote Appium), and machine config (aliases, team, runner paths, base caps).
- **Conformance kit**: `runnerContract` checks that stop calls the endpoint before kill and verifies, and that an adopted runner is left running and reported. devicectl fixtures cover none, one, two or simulators mixed in. Runner log fixtures per Xcode version cover passcode, automation-mode timeout, errSecInternalComponent, trust prompt, and an unknown stall becoming unknown-device-prompt. `driverContract` asserts that shot goes through capture. Start is refused without a lease and with an external lease.
- **Lineage**:
  - The platform repository's runner start script: keeps the tunnel lookup per run, reuse when `/status` is ready, the detached test-without-building and `/wda/shutdown` before kill. Fixed: hard-coded identifiers, awk scraping, a blind 90 s poll and no lease. It is replaced by `drive phone runner start|stop|status --shared`.
  - legato `scripts/device/native-control.sh`, `ctl.sh`: keeps CoreDevice capture, points rather than pixels, hold, swipe-with-hold, press-then-slide, launch with `--terminate-existing` returning the pid, and both execution allowances. Fixed: about 30 s per action becomes a persistent runner.
  - the platform repository's device-measure `measure.sh`: keeps GUI-domain build and run. Fixed: an unbounded gui_run becomes a bounded GuiLauncher.
- **Not included**:
  - Safari inspection on a physical iPhone, until a measured need.
  - The Appium LaunchAgent, the reverse tunnel, the simulator guard and device identities: these are machine configuration.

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
- **Not included**: the project stacks, which become project scripts on proc/service. Calling the machine's simulator guard.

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
- proc: `Exec`, `spawnGroup` (with `extraFds`), `SpawnGroup`, `killGroup`, `runBounded`, `Claim<T>`, `Stopper`, `Supervisor`, `inProcessOwner`, `Lease`, `LaunchConfig`, `startService`, `ProcFailures`/`ProcFailure`. agent-stdio's Node Spawner uses spawnGroup (with extraFds for credentials) and killGroup, test-gate takes `spawn?: SpawnGroup`, and git runners in products use runBounded.
- browser: `BrowserSession`, `LaunchOptions`, `Channel`, `Switch`, `Engine`, `Recorder`, `PageState`, `Detector`, `Fence`, `PdfRenderer`, `PdfRequest`, `BrowserFailures`/`BrowserFailure`, FakePage. timetracking uses ./pdf and ./pdf-sidecar.
- measure-harness: `HarnessCommand`, `parseScript`, for on-device measurements.

**Imported.**
- base: `Clock`, `systemClock`, `Random`, `randomInt`, `Json`, `Cancel`, `every`, `sleep`, `withTimeout`, `createLimiter`, `errorCode`, ./pool `ResourcePool`, ./paths `keelPaths`, `KeelPaths`, `ensurePrivateDir` and `ownDir`, and the fakes in ./testing/clock and ./testing/random.
- result: `Result`, `defineFailures`, `FailureOf`, `InvariantError`, and ./invariant `invariant` and `assertNever`.
- log: `Logger`, `Level`, `noopLogger`, and from ./redact `createRedactor`, `Redactor`, `redactUrl` and `redactHeaders`.
- file-lock: `acquire`, `tryAcquire`, `LockHandle`, `LockFailures`.
- contract-kit: `defineContract`, `runContract`, `vitestApi`, `nodeTestApi`.
- zod 4 validates drive.json, envelopes, launch.json and sidecar frames.

**Paths.**
- `<config>/drive.json`.
- `<state>/drive/{sessions,holders,leases}`.
- `<cache>/measure-harness/`.

Every keel release pins one playwright-core version for all browser-using bundles.

## Measurements before choices are final

- **Recording redaction.** Confirm that a trace and HAR carry no Cookie or Authorization header, and that the DEBUG removal silences `pw:protocol`.
- **Python over CDP.** Check whether the session recorder sees pages a Python client creates. If it does not, keel_drive.py gets `record(page)`.
- **WebDriverAgent typing and tree fidelity on the device.** If characters drop despite read-back, `keys` becomes the default for the system keyboard. The persistent-harness runner is revisited only if WebDriverAgent fails.
- **GUI-domain need.** Check whether harness run and runner start need the GUI launchd domain. A wrong choice shows up as signing-needs-desktop, not as a hang.
- **Simulator guard.** Have `drive doctor sim` verify that the guard reports a held simulator as attached.
- **drive's own suite (measured).** On a local development machine, Vitest runs drive's 210 tests in 10 files in about 315 to 350 ms wall time over three runs; the slowest single test takes about 27 ms. This covers only the contract, the grammar and FakeDriver. No target exists yet, so every timing on a browser, simulator or device stays unmeasured.

## Decisions

- **Consent before controlling a physical iPhone or Android device** is a line in the chat: the agent says which device it will use and for what, then runs `drive claim` itself. No permission rule enforces it. The lease stays as coordination: exclusive use, expiry and handback between sessions. A background agent without a lease still exits 10.
- **Registry.** keel publishes to public npm under `@keel-kit`, so plugins and plugin-built products install drive-cli and browser without a token, and no vendoring tool is built.

## Open decisions

None for this domain.

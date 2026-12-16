# @keel-kit/drive

## Purpose

The interaction contract that every target and every consumer shares: one `Driver` interface with one verb
set for a web browser, an iOS simulator, a physical iOS device and an Android device. The package holds the
locator, point and condition grammars, the closed error, exit, owner-reason and resource enums, the JSON
envelope, the scratch policy, the machine config schema and `FakeDriver`. It drives nothing itself: each target
package implements `Driver`, and the CLI and product flows consume it.

Four rules shape it. `capabilities` is the only switch: a verb outside it returns `UNSUPPORTED` with a hint and
never fakes a result. Waits name an explicit condition and never sleep. A state that needs the owner is reported
at once with exit 10. Nothing secret is printed: the credential shapes are redacted always, and the secrets a
session uses (a typed password, say) once they are handed to the redactor (see Envelope).

## Install

```sh
pnpm add @keel-kit/drive @keel-kit/base @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contract in @keel-kit/drive/testing
```

Pin exact versions in applications; inside keel, the keel packages and `zod` are caret peers. Available once
keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/drive` | neutral | `@keel-kit/base`, `@keel-kit/log` (root and `./redact`), `@keel-kit/result`, `zod` |
| `@keel-kit/drive/node` | node | the above, `@keel-kit/base/paths`, `node:fs`, `node:path` |
| `@keel-kit/drive/testing` | neutral | `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/drive/testing/driver` | neutral | the root's imports |

## API

### Vocabulary

```ts
const TARGET_KINDS = ["web", "ios-sim", "ios-device", "android"] as const;      type TargetKind
const VERBS = ["open", "tap", "drag", "pinch", "type", "key", "scroll", "wait", "shot", "tree",
  "measure", "logs", "requests", "eval", "trace"] as const;                     type Verb   // no sleep verb
const POINT_UNITS = ["css", "pt"] as const;                                     type PointUnit
interface Point { unit: PointUnit; x: number; y: number }
const UNITS_BY_TARGET: Record<TargetKind, readonly PointUnit[]>;   // web css; ios-sim css+pt; devices pt
type Locator = { by: "css"; selector } | { by: "role"; role; name? } | { by: "text"; text; exact? }
  | { by: "label"; label } | { by: "id"; id } | { by: "point"; at: Point };
type Condition = { kind: "visible" | "hidden"; at: Locator } | { kind: "text"; text } | { kind: "url"; pattern }
  | { kind: "js"; expr } | { kind: "frontmost"; app } | { kind: "keyboard"; up } | { kind: "quiet"; quietMs };
const NEEDS_OWNER_REASONS;  type NeedsOwnerReason   // device-locked, automation-passcode, trust-prompt,
  // developer-mode-off, signing-needs-desktop, sudo-required, consent-required, unknown-device-prompt
const RESOURCE_TYPES: readonly ["sim", "runner", "android-device"];  type ResourceType
const EXIT = { ok: 0, failed: 1, usage: 2, missing: 3, unreachable: 4, timeout: 5, busy: 6, unsupported: 7, owner: 10 };
const DEFAULT_TIMEOUT_MS = { web: 10_000, "ios-sim": 10_000, "ios-device": 15_000, android: 15_000,
  server: 60_000, runner: 120_000 };
const SCRATCH_ENV = "KEEL_DRIVE_SCRATCH";
```

### Grammar

| Locator | Means |
|---|---|
| `css=SELECTOR` | a CSS selector |
| `role=ROLE`, `role=ROLE:NAME` | an accessibility role, optionally with its accessible name (everything after the first colon) |
| `text=TEXT`, `text-is=TEXT` | text that contains TEXT; text that is exactly TEXT |
| `label=LABEL`, `id=ID` | an accessible label; a stable identifier |
| `css:X,Y`, `pt:X,Y` | a point in page coordinates; in screen points. X and Y are decimal numbers: an optional `-`, digits, optionally `.` and more digits, optionally an exponent (`1e+21`, `5e-7`). `.5`, `1.`, `+1` and spaces are refused |
| `X,Y` | a bare point: read with `LocatorOptions`; `locatorOptionsFor(kind)` refuses it where both units exist and gives it the target's one unit otherwise; without options it reads as `css` |

| Condition | Holds when |
|---|---|
| `visible=LOCATOR`, `hidden=LOCATOR` | the locator matches a visible node; matches none or only hidden ones |
| `text=TEXT` | the screen contains TEXT |
| `url=PATTERN` | the URL matches: with `*` a glob over the whole URL, without one a substring |
| `js=EXPR` | the expression is truthy |
| `frontmost=APP` | the app is in front |
| `keyboard=up`, `keyboard=down` | the on-screen keyboard is up or down |
| `quiet=MS` | no request has been in flight for MS milliseconds |

```ts
interface LocatorOptions { requireUnit?: boolean; unit?: PointUnit }    // how a bare X,Y is read
function locatorOptionsFor(kind: TargetKind): LocatorOptions;
function parseLocator(s: string, o?: LocatorOptions): Result<Locator, DriveFailure>;
function parseCondition(s: string, o?: LocatorOptions): Result<Condition, DriveFailure>;
function parsePoint(s: string, o?: LocatorOptions): Result<Point, DriveFailure>;
function formatLocator(l: Locator): string;  function formatCondition(c: Condition): string;  function formatPoint(p: Point): string;
function urlMatches(url: string, pattern: string): boolean;
const LOCATOR_FORMS: readonly string[];  const CONDITION_FORMS: readonly string[];
```

Values are taken verbatim after the first `=`. Every refusal is `USAGE`, and its hint lists the valid forms.
Coordinates are decimal numbers, with an exponent as JavaScript writes very large or small ones (`1e+21`,
`5e-7`). They follow JSON's number form, leading zeros allowed: digits on both sides of a decimal point and
no `+` sign, so `.5`, `1.` and `+1` are refused on purpose and any JSON reader reads a coordinate the same
way. Every malformed number gets the same message, asking for two finite numbers; only text after `css:`
that cannot be numbers at all (`css:.btn`) is pointed at `css=SELECTOR`. A parser reads a bare `X,Y` through its options: pass `locatorOptionsFor(kind)` whenever there is a
target, because without options a bare point is silently `css`.

The format functions write the canonical form, which the parsers read back to the same value. The types are
wider than the grammar. These values have no written form, because their text would be refused or read back
as something else, and formatting one is a bug that throws an `InvariantError`:

- an empty selector, text, label, id, URL pattern, expression or app;
- a role that is not a letter followed by letters, digits, `_` and `-` (a role holding a colon reads back
  with the rest as its name), or an empty accessible name;
- a coordinate that is not finite;
- a `quietMs` that is not a whole number of at least 1.

A locator or condition built in code is checked by formatting it; one read by a parser always has a written
form.

```ts
parseLocator("role=button:Save changes");            // { by: "role", role: "button", name: "Save changes" }
parseLocator("10,20", locatorOptionsFor("ios-sim"));   // USAGE: write css:X,Y or pt:X,Y
parseCondition("visible=css=#toast");                  // { kind: "visible", at: { by: "css", selector: "#toast" } }
```

### Failures and exit codes

```ts
interface DriveDetails { holder?: string; until?: string; tail?: string[]; wait?: WaitDetails }
interface WaitDetails { condition: string; timeoutMs: number; elapsedMs: number; last?: string }
interface DrivePayload { hint: string; needsOwner?: NeedsOwnerReason; details?: DriveDetails }
// DriveFailures.make(kind, message, payload, cause?): the payload carries the hint; a cause is a separate
// fourth argument, kept on the failure and never put on the wire.
DriveFailures.make("TARGET_NOT_FOUND", "nothing matches id=save", { hint: "run tree" }, thrown);
const DriveFailures: Failures<{ USAGE: DrivePayload; TOOL_MISSING: …; BROWSER_MISSING; CHANNEL_MISSING;
  LAUNCH_FAILED; ATTACH_FAILED; DISPLAY_UNAVAILABLE; PROFILE_LOCKED; SERVER_NOT_UP; SERVER_EXITED; WAIT_TIMEOUT;
  TARGET_NOT_FOUND; TARGET_COVERED; TAP_MISSED; TYPE_MISMATCH; KEYBOARD_NOT_UP; DEVICE_NOT_FOUND;
  DEVICE_UNREACHABLE; TUNNEL_UNAVAILABLE; RUNNER_NOT_READY; RUNNER_SHARED; LEASE_HELD; UNSUPPORTED;
  NEEDS_OWNER; TEARDOWN_INCOMPLETE }>;
type DriveFailure; type DriveErrorCode = DriveFailure["kind"]; type DriveWireFailure;   // wire form, no cause
function exitOf(kind: DriveErrorCode): ExitCode;
function exitOfFailure(f): ExitCode;                     // 10 whenever needsOwner is set
function needsOwnerFailure(reason, message, hint, details?): DriveFailure;
function unsupported(verb, driver): Result<never, DriveFailure>;   // UNSUPPORTED naming what the target supports
function checkPoint(kind, p: Point): DriveFailure | undefined;      // USAGE for a unit the target lacks
function checkTimeout(timeoutMs: number): DriveFailure | undefined; // USAGE below 0 or not finite
```

The codes are upper-case because they are the wire and exit vocabulary of the CLI. Every payload has a
non-empty hint. Exit codes per kind:

| Exit | Kinds |
|---|---|
| 1 failed | LAUNCH_FAILED, SERVER_EXITED, TARGET_NOT_FOUND, TARGET_COVERED, TAP_MISSED, TYPE_MISMATCH, KEYBOARD_NOT_UP, TEARDOWN_INCOMPLETE |
| 2 usage | USAGE |
| 3 missing | TOOL_MISSING, BROWSER_MISSING, CHANNEL_MISSING, DISPLAY_UNAVAILABLE, DEVICE_NOT_FOUND |
| 4 unreachable | ATTACH_FAILED, DEVICE_UNREACHABLE, TUNNEL_UNAVAILABLE, RUNNER_NOT_READY |
| 5 timeout | SERVER_NOT_UP, WAIT_TIMEOUT |
| 6 busy | PROFILE_LOCKED, RUNNER_SHARED, LEASE_HELD |
| 7 unsupported | UNSUPPORTED |
| 10 owner | NEEDS_OWNER, and any failure that carries `needsOwner` |

### Driver

```ts
type OpenTarget = { url: string } | { app: string; args?: string[]; env?: Record<string, string>; relaunch?: boolean };
const TYPE_VIAS = ["set", "keys", "runner"] as const;  type TypeVia
interface LogsOptions { sinceMark?: number; level?: Level }   // Level from @keel-kit/log; level is a floor
interface RequestsOptions { sinceMark?: number }

interface Driver {
  readonly kind: TargetKind; readonly capabilities: ReadonlySet<Verb>;
  open(to: OpenTarget): Promise<Result<{ pid?: number }, DriveFailure>>;
  tap(at: Locator, o?: { holdMs? }): Promise<Result<TapReport, DriveFailure>>;
  drag(from: Point, to: Point, o?: { pressMs?; ms?; holdMs? }): Promise<Result<void, DriveFailure>>;
  pinch(c: Point, scale: number, o?: { ms? }): Promise<Result<void, DriveFailure>>;
  type(text: string, o?: { into?: Locator; replace?: boolean; via?: TypeVia }): Promise<Result<{ value?: string }, DriveFailure>>;
  key(name: string): Promise<Result<void, DriveFailure>>;
  scroll(o: { into?: Locator; dy?: number }): Promise<Result<void, DriveFailure>>;
  wait(c: Condition, o?: { timeoutMs? }): Promise<Result<{ elapsedMs: number }, DriveFailure>>;
  shot(name?: string): Promise<Result<Artifact, DriveFailure>>;
  tree(): Promise<Result<A11yNode, DriveFailure>>;
  measure(at: readonly Locator[], o?: { expect?: readonly Condition[] }): Promise<Result<Measurement[], DriveFailure>>;
  logs(o?: LogsOptions): Promise<Result<LogEntry[], DriveFailure>>;
  requests(o?: RequestsOptions): Promise<Result<RequestEntry[], DriveFailure>>;
  eval(js: string): Promise<Result<unknown, DriveFailure>>;
  trace(op: "start" | "stop"): Promise<Result<Artifact | undefined, DriveFailure>>;
  state(): Promise<SessionState>;
  close(): Promise<TeardownReport>;                  // idempotent
}
function notStopped(report: TeardownReport): readonly TeardownItem[];   // failed and kept items; complete stays true for kept
interface TapReport { at: Point; landing: "verified" | "unverified"; target?: string }
interface Artifact { kind: "screenshot" | "recording" | "trace" | "file"; path: string; mime: string; bytes?: number }
interface A11yNode { role: string; name?; value?; id?; frame?: Rect; states?: string[]; children?: A11yNode[] }
interface Rect { unit: PointUnit; x; y; width; height }
type Measurement = { of: "locator"; at; found; visible?; rect?; text?; metrics? } | { of: "expect"; condition; met; last? };
interface LogEntry { mark: number; at: number; level: Level; source: string; text: string }
interface RequestEntry { mark; method; url; resourceType?; status?; startedAt; endedAt?; bytes?; failure? }
interface SessionState { kind; closed; url?; title?; app?; pid?; keyboardUp?; tracing; marks: { logs; requests } }
interface TeardownReport { items: { what; outcome: "stopped" | "kept" | "already-gone" | "failed"; reason? }[]; complete: boolean }
```

- An implementation checks capabilities first: a verb outside them answers `unsupported(verb, this)` whatever
  its arguments. A point in a unit the target lacks is `USAGE` (`checkPoint`), for every verb that takes one,
  `type` and `scroll` into a point included. A caller's timeout below 0 or not finite is `USAGE`
  (`checkTimeout`), never a throw.
- `measure` returns one entry per locator, then one per expectation, in the order given.
- `mark` is an entry's 1-based sequence number in the session; `sinceMark: n` returns only later entries, and
  `state().marks` gives the last mark handed out. URLs in requests and state are redacted.
- `shot` never overwrites an earlier shot of the session: a name whose file the session already wrote (an
  unnamed shot's file included, compared without case) is `USAGE`, and an unnamed shot takes a path no earlier
  shot has.
- `close` leaves adopted things running and reports them as `kept`; a second close stops nothing and reports
  complete. After close, every verb in capabilities fails with `USAGE` (start a new session), the same kind
  for each, and every verb outside them still answers `UNSUPPORTED`, because capabilities are checked first.

### Waiting

```ts
interface Probe { met: boolean; last?: string }
function pollUntil(probe: () => Probe | DriveFailure | Promise<Probe | DriveFailure>, o: { clock: Clock; condition: Condition; timeoutMs: number;
  pollMs?: number /* 100 */; context?: () => WaitContext; redactor?: Redactor }): Promise<Result<{ elapsedMs }, DriveFailure>>;
function waitTimeoutFailure(i: { condition; timeoutMs; elapsedMs; last?; context?: { title?; url?; recent? }; redactor? }): DriveFailure;
```

`pollUntil` is the one waiting loop: it looks at once, then every `pollMs` on the injected clock, and a last
time at the deadline. A probe that meets a state the wait cannot outlast (the owner is needed, the device went
away) returns that `DriveFailure`, and the wait ends with it at once instead of running out the timeout. A
probe that throws is a bug. Check a caller's timeout with `checkTimeout` before calling. On timeout it returns `WAIT_TIMEOUT`, whose message reads like

```text
wait for visible=id=done timed out after 300 ms (timeout 300 ms); last value: hidden; title "Checkout" at https://shop.example/pay
```

and whose `details.wait` carries the condition, the timeout, the elapsed time and the last value, with the last
ten recent errors in `details.tail`. The URL loses its query, fragment and userinfo, and all text passes the
redactor.

### Envelope

```ts
interface Envelope { ok: boolean; verb: string; session?: string; data?: Json; artifacts?: Artifact[]; error?: DriveWireFailure }
const envelopeSchema: z.ZodType<Envelope>;            // ok is true exactly when error is absent
function toEnvelope(verb: string, r: Result<unknown, DriveFailure>, o?: { session?; artifacts?; redactor? }): Envelope;
function exitOfEnvelope(e: Envelope): ExitCode;
```

`toEnvelope` puts the `Artifact` that `shot` or `trace` returns under `artifacts`, and every other value under
`data`, whatever its shape: an `eval` result that looks like an artifact is data, because an artifact is a file
the session wrote inside scratch. A failure goes in its wire form, never its cause. Data, messages, hints and details all pass the redactor (`@keel-kit/log/redact`;
the credential shapes when none is given, plus exact secret values when one is). A failure without a hint is
a bug and throws an `InvariantError`.

```json
{"ok":false,"verb":"tap","session":"web-1","error":{"kind":"NEEDS_OWNER","message":"the device is locked","hint":"unlock it, then run the step again","needsOwner":"device-locked"}}
```

The credential shapes are patterns for labelled tokens and keys; they do not know a session's own secrets, and
a short password is not caught by them. `type` answers with the field's value, so a typed secret lands in
`data` unless the redactor knows it. Give every secret a session uses to one redactor and pass it to
`toEnvelope`, `pollUntil` and `waitTimeoutFailure`:

```ts
import { createRedactor } from "@keel-kit/log/redact";
const redactor = createRedactor({ exact: () => [password] });   // read on every call
toEnvelope("type", await driver.type(password, { into }), { redactor });   // data: { value: "[redacted]" }
```

### Scratch policy and machine config

The Node subpath shares the parsed `Command` shape and its `opt` and `many` accessors between CLI and target packages. `driveRoots` resolves machine paths and the shared state folder. `deviceAlias` and `deviceId` select the requested alias and its configured identifier.

```ts
function artifactPath(scratch: string, name: string, ext: string): Result<string, DriveFailure>;   // neutral; ext without the dot
interface MachineConfig { aliases?: Record<string, string> /* alias -> device identifier */; signing?: { team?; bundlePrefix? }; runner?: { project?; derivedData?; port? };
  harness?: { dir? }; simulator?: { name?; runtime? }; channels?: string[]; appiumCaps?: Record<string, Json> }
const machineConfigSchema: z.ZodType<MachineConfig>;  // strict: an unknown key is refused
function deviceLabel(id: string, aliases?: Record<string, string>, o?: { ordinal? }): string;   // the alias, or "unaliased device [N]"
deviceLabel("SERIAL-1", { "test-phone": "SERIAL-1" });   // "test-phone": aliases map alias -> identifier, as in drive.json

// @keel-kit/drive/node
function scratchDir(o: { session; env; paths: KeelPaths; cwd?; ceiling?; logger? }): Result<string, DriveFailure>;
function assertInScratch(path: string, scratch: string): Result<string, DriveFailure>;
function machineConfigPath(paths: KeelPaths): string;      // <config>/drive.json
function readMachineConfig(paths: KeelPaths, o?: { logger? }): Result<MachineConfig, DriveFailure>;
```

- Artifacts go to `$KEEL_DRIVE_SCRATCH` (absolute, used as given), else `<git root>/.claude/tmp/drive/<session>/`,
  else `<cache>/drive/scratch/<session>/`; the last two are created 0700. `scratchDir` returns the directory
  with symlinks resolved. The git root is the nearest folder at or above `cwd` with a `.git`; `ceiling` is the
  highest folder the walk looks at (default none, up to the filesystem root).
- `assertInScratch` takes a relative path inside scratch and refuses with `USAGE` any path that lands outside
  it, after `..` and after following symlinks, dangling ones included: a link whose target does not exist yet
  is followed to that target, because a write through it creates the target. Write to the returned path. There
  is no escape flag. `artifactPath` refuses any name that is not one plain file-name segment and any extension
  that is not 1 to 10 letters and digits. A name that already ends in the extension keeps it: `after-login.png`
  with `png` is `after-login.png`, not `after-login.png.png`.
- `<config>/drive.json` holds device aliases (alias -> identifier), the signing team and bundle prefix, the runner and harness paths,
  the default simulator, preferred browser channels and base remote-session capabilities. drive never writes
  it. A missing file is an empty config; bad JSON or a refused setting is `USAGE` naming the file and the field.
  Human output shows devices only by `deviceLabel`: the alias, or `unaliased device` with no part of the
  identifier, together with a hint to name the device under `aliases`.

## Seams

- **Driver** is the seam this package owns; `keel.seams` is `["driver"]`. Each target package implements it;
  the CLI and product flows consume it.
- Injected: the `Clock` from base into `pollUntil` and `FakeDriver`; the `Redactor` from log into the envelope
  and the timeout message; env, `KeelPaths`, the working directory and `logger?: Logger` into `./node`.

```ts
// ./testing
interface DriverSubject { driver: Driver; scratch: string; unmet: Condition; met?: Condition;
  pass?(ms: number): Promise<void>; produce?(): Promise<void> }
const driverContract: Contract<DriverSubject>;
function describeDriverConformance(make: () => DriverSubject | Promise<DriverSubject>, api: TestApi, o?: RunOptions): void;
const grammarTable: { locators; conditions; refusedLocators; refusedConditions };   // round-trip rows

// ./testing/driver
class FakeDriver implements Driver {
  constructor(o: { clock: Clock; scratch: string; screens: FakeScreen[]; kind?; capabilities?; routes?; apps?;
    eval?(js, screen): unknown; pollMs? });
  readonly calls: FakeCall[]; readonly artifacts: Artifact[]; readonly screen: FakeScreen;
  failNext(verb: Verb, failure: DriveFailure): void;
}
interface FakeScreen { name; tree: A11yNode; url?; title?; app?; keyboardUp?; taps?: Record<id, screen>;
  keys?: Record<key, screen>; after?: { ms; to }; logs?: FakeLogLine[]; requests?: FakeRequest[];
  needsOwner?: NeedsOwnerReason }
```

`driverContract` derives what it checks from `capabilities`: every verb outside them answers `UNSUPPORTED`
(exit 7) with a hint naming the verb, and no verb inside them does. `shot` writes only inside scratch,
refuses or contains names like `../escape`, and refuses as `USAGE` a name already used and the file name of
an earlier unnamed shot. `wait` on `unmet` fails with `WAIT_TIMEOUT` naming the condition,
the timeout, the elapsed time and the last value, and a timeout below 0 or not finite is `USAGE`. A bare `X,Y`
is refused where both units exist, and a point in a unit the target lacks is `USAGE` for every verb in
capabilities that takes one. Logs and requests must hold entries (call `produce` to make some when the start
screen has none); their marks rise and `sinceMark` returns exactly the later entries. Answers wrapped by
`toEnvelope` validate against `envelopeSchema`. Owner kinds map to exit 10, in the failure and its envelope.
`close` is idempotent; after it every verb in capabilities fails with `USAGE` and every other verb answers
`UNSUPPORTED`. Every failure seen carries a hint, matches the wire schema and
exits 10 exactly when it is an owner state. Give `pass` when the driver runs on a fake clock; a driver on the
real clock spends about 30 ms in the timeout case. A subject that cannot produce log or request entries skips
the marks case with a reason (`RunOptions.skip`).

The cases, by the exact names `RunOptions.skip` takes (also `driverContract.cases.map((c) => c.name)`):

- `kind and capabilities come from the closed sets`
- `every verb outside capabilities returns UNSUPPORTED with a hint, exit 7`
- `a verb inside capabilities never answers UNSUPPORTED`
- `shot writes only inside scratch`
- `wait fails with WAIT_TIMEOUT naming the condition, the timeout, the elapsed time and the last value`
- `wait refuses a negative or non-finite timeout as USAGE`
- `a bare X,Y is refused where both units exist, and a point in a unit the target lacks is USAGE for every verb`
- `logs and requests hand out rising marks and filter by sinceMark`
- `answers wrap in envelopes that validate against envelopeSchema`
- `owner kinds map to exit 10, in the failure and in its envelope`
- `close is idempotent and ends the session` (every verb is called after close: `USAGE` inside capabilities,
  `UNSUPPORTED` outside)

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeDriverConformance } from "@keel-kit/drive/testing";

describeDriverConformance(async () => {
  const driver = await startMyDriver(fixture);
  return { driver, scratch: fixture.scratch, unmet: { kind: "text", text: "never shown" } };
}, vitestApi, {
  skip: [{ case: "logs and requests hand out rising marks and filter by sinceMark", reason: "no log source" }],
});
```

`FakeDriver` plays scripted screens on the injected clock: taps and keys move between screens, `after` moves
by itself once its time has passed on the clock, and typing changes node values. Entering a screen emits its log
lines and requests, every time, as a page logs again when it reloads: the start screen at construction and again
when `open` lands on it. css locators match `#id` only. `routes` and `apps` match the whole URL or app
identifier exactly, query included; anything else is `LAUNCH_FAILED`. It writes no files: `shot` and `trace`
return artifacts with paths inside scratch and record them in `artifacts`. A named shot is `<name>.png`; an
unnamed one is the first of `shot-1`, `shot-2`, … not yet handed out, and a name whose path was handed out
already is `USAGE`. `failNext` makes the next call of a
verb return a given failure, such as `NEEDS_OWNER`. A screen with `needsOwner` stands for an owner state: while
it shows, every verb fails with `NEEDS_OWNER` and that reason, and a wait ends with it on the look that sees it.
A script that names a missing screen throws an `InvariantError`.

`wait` looks at once and then sleeps on the injected clock between looks. On a fake clock a wait whose
condition does not hold yet settles only while the clock moves, so start it, advance, then await it; awaiting
first never returns:

```ts
import { fakeClock } from "@keel-kit/base/testing/clock";
const clock = fakeClock();
const driver = new FakeDriver({ clock, scratch, screens });
const waiting = driver.wait({ kind: "text", text: "Welcome" }, { timeoutMs: 1_000 });
await clock.advance(1_000);   // DriverSubject.pass does this for the contract
const r = await waiting;      // ok once the text shows, WAIT_TIMEOUT at the deadline
```

## Testing

- `test/driver.contract.test.ts`: `FakeDriver` passes `driverContract` as a web driver with every verb, an
  ios-sim driver with both units, an android driver with five verbs and a driver with none.
- `test/contract-teeth.test.ts`: the contract fails a driver that fakes a verb outside its capabilities, writes
  a shot outside scratch, times out without naming the wait, answers a bad timeout with anything but `USAGE`,
  types into a point in a unit the target lacks, returns no log entries or ignores `sinceMark`, stops
  something on a second close, still answers a verb other than the first after close, answers a verb in
  capabilities with `UNSUPPORTED` after close, or lets a shot overwrite an earlier one.
- `test/contract-owner-exit.test.ts`: with `NEEDS_OWNER` mapped to the wrong exit code, the owner-exit case
  fails.
- `test/grammar.test.ts`: the round-trip table, one test per row, the refused forms and their hints, every
  malformed number getting the numbers message, points with exponents and -0 reading back, the format
  functions refusing every value with no written form, bare points per target and `urlMatches`.
- `test/failures.test.ts`: the exit code of every kind, 8 and 9 left free, owner reasons exiting 10, the
  required hint, `unsupported` and `checkPoint`, the stated timeouts, and type-level checks with
  `@ts-expect-error`.
- `test/wait.test.ts`: `pollUntil` on the fake clock (early success, the look at the deadline, the timeout
  message and details, a probe that ends the wait with a failure, a zero timeout) and the redaction of URLs and recent errors.
- `test/envelope.test.ts`: data, artifacts and failures in envelopes (an artifact-shaped value from another verb
  stays data), the cause left out, redaction, the schema's ok/error rule, the machine config schema and
  `deviceLabel` showing no part of an unaliased identifier.
- `test/scratch.test.ts`: `artifactPath` names and extensions, a name that already ends in the extension, one
  test per refused form.
- `test/node.test.ts`: the scratch order, the git-root ceiling, a relative variable, a session name that is a
  path, paths, symlinks and dangling symlinks leaving scratch, a link loop, and reading `drive.json`, on
  temporary directories that the tests never write outside.
- `test/fake-driver.test.ts`: screens, typing, measure, the request ledger and `quiet=`, logs by mark and level,
  the timeout context, artifacts and shot names (no shot overwriting another), scripted failures, owner screens ending a wait at once, units for `type` and
  `scroll`, and bad timeouts.

## Lessons

- Fixed sleeps were the commonest step in session scripts, and a long default timeout was the commonest error.
  There is no sleep verb, every wait names a condition, the defaults are stated per target, and a timeout
  message names the condition, the elapsed time, the last value, the page title, the redacted URL and the
  recent errors, so the step can be fixed without a rerun.
- A coordinate without a unit is a bug waiting for a different screen: a fixed offset between page coordinates
  and screen points broke on the next device. Points always carry `css` or `pt`, and a bare pair is refused
  where both exist.
- A verb a target cannot do must say so. A fake success reads as a pass; `UNSUPPORTED` with what the target can
  do lets the caller pick another route.
- A state only the owner can resolve (a locked device, a trust prompt, a passcode) is never waited out: it is
  reported at once with its own exit code, kept apart from ordinary failures.
- Error codes form a closed set with one exit code each, and every failure carries a hint, so an agent can act
  on the code alone.
- An output path is checked after resolving `..` and symlinks: a check on the written string alone lets a link
  inside scratch write anywhere. A dangling link counts too: treating it as a file not yet written lets the
  write create its target outside scratch.
- A wait loop must let its probe end the wait with a failure. A probe that can only say "not yet" turns a
  locked device into a full timeout with the wrong exit code.
- An envelope classifies a value by the verb that produced it, not by its shape: page code can return anything,
  including something that looks like a file the session wrote.
- A contract check whose expected value is computed by the code under test cannot fail. Write the expected
  value out (exit 10 for owner states), and require the entries a filter is tested on to exist.
- A formatter over types wider than the grammar must refuse what the grammar cannot write: a role holding a
  colon, written silently, reads back as a different role with a name.
- A rule stated as "fails" is checked as the exact failure: a closed session that answers `UNSUPPORTED` for a
  verb it lists passed a check that only asked for any failure.
- A test that walks up the filesystem needs a ceiling: a temporary folder can sit inside some other checkout.
- Everything that reaches output passes the shared redactor: tails of server logs and URLs with tokens in the
  query are where secrets leak.

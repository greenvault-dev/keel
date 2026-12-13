# @keel-kit/measure-harness

## Purpose

On-device measurement on a physical iPhone, as assets with a small TypeScript entry:

- `harness/`: an XCTest host app and UI-test runner (an xcodegen spec, Swift and a small Objective-C touch
  synthesizer). The runner executes a command script: it activates apps, guards against touching the wrong
  app, taps, presses, drags, runs 60 Hz finger paths and pinches, takes screenshots and accessibility trees,
  logs element frames, and starts an on-screen clock. The host app carries a specimen screen of native
  controls and the clock: a Picture-in-Picture tile whose bars encode true time in every recorded frame.
- `calibration/`: a static hand-calibration page (tap scatter, swipe travel, hold, reach, runtime values)
  that hands its results back as JSON by copy or download. It makes no network calls.
- `analyze/analyze.py`: the video analysis, a uv script. `clock` reads each frame's true time from the tile,
  `track` follows one brightness edge along a pixel line, and `fit` fits a damped spring.

`parseScript` validates a script before the build and run, which take about half a minute.

The TypeScript entry does not spawn, build or run anything. The caller copies `HARNESS_DIR` into its cache,
generates and builds there in the desktop session, and runs scripts with a bounded wait: keel's planned
`ios-device` package is meant to do this; until then, the commands under "Building and running" do it by hand.
`analyze.py`, when run, starts ffmpeg and ffprobe with time limits.

## Install

```sh
pnpm add -D @keel-kit/measure-harness
```

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer. The
harness needs Xcode and xcodegen (last built with Xcode 27.2 and xcodegen 2.46.0, deployment target iOS 26.0);
the analysis needs uv, and ffmpeg and ffprobe for `clock`. analyze.py pins numpy, scipy and pillow in its
inline header and needs Python 3.12 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/measure-harness` | node | `node:url` |

## API

```ts
const HARNESS_DIR: string;            // project.yml, Host/, UITests/: copy it before generating
const CALIBRATION_PAGE_DIR: string;   // index.html
const ANALYZE_PY: string;             // run as `uv run --script <ANALYZE_PY> clock|track|fit ...`
const HARNESS: {                      // facts of the harness sources
  spec: "project.yml"; project: "Measure.xcodeproj"; scheme: "Measure";
  hostTarget: "Host"; testTarget: "UITests";
  bundleSuffix: { host: ".host"; uitests: ".uitests" };
  env: { bundlePrefix: "MEASURE_BUNDLE_PREFIX"; team: "MEASURE_TEAM" };
  scriptEnv: "TEST_RUNNER_MSCRIPT"; logPrefix: "MLOG"; cacheDir: "measure-harness";
};

const HARNESS_OPS: readonly ["app", "activate", "launch", "home", "wait", "shot", "tree", "guard", "tap",
  "press", "drag", "path", "tapid", "taplabel", "exists", "type", "frame", "tapcontains", "value", "pinch",
  "state", "clock"];
type HarnessOp = (typeof HARNESS_OPS)[number];
interface HarnessCommand { readonly op: HarnessOp; readonly args: readonly (string | number)[] }
type HarnessArgs = {                  // each op's arguments, checked at compile time
  tap: readonly [x: number, y: number]; clock: readonly ["start" | "stop"]; type: readonly [text: string];
  path: readonly [start: `${number},${number}`, ...segments: string[]]; /* ... every op */ };
  // `${number},${number}` also admits "10, 10" and "1e3,0"; formatScript refuses those at run time
type TypedHarnessCommand = { [K in HarnessOp]: { readonly op: K; readonly args: HarnessArgs[K] } }[HarnessOp];
interface ParsedScript {
  commands: HarnessCommand[];   // empty when there is any error
  warnings: string[];           // runs, but probably not as meant
  errors: string[];             // the runner would misread or crash on it
  script: string;               // the canonical text to send; empty on errors
}
function parseScript(script: string): ParsedScript;   // anything but a string: one error, no throw
function formatScript(commands: readonly HarnessCommand[]): string;   // throws TypeError when invalid
interface PathMark { command: number; kind: "shot" | "tree"; at: number; name: string }
function pathMarks(commands: readonly HarnessCommand[]): PathMark[];  // the attachments paths take
```

```ts
const r = parseScript("activate com.example.app ; guard com.example.app ; tree list ; tap 200 140");
if (r.errors.length > 0) return fail(r.errors);
for (const w of r.warnings) log.warn("harness.script", { w });
await run({ [HARNESS.scriptEnv]: r.script });   // the caller's bounded run
```

A script without errors always has at least one command. To build commands in code, type them as
`TypedHarnessCommand[]`: a wrong argument count or type is then a compile error rather than a `TypeError` from
`formatScript`.

```ts
const commands: TypedHarnessCommand[] = [
  { op: "activate", args: ["com.example.app"] }, { op: "guard", args: ["com.example.app"] },
  { op: "path", args: ["10,10", "m:200,10,0.4", "shots:0.2"] },
];
const text = formatScript(commands);
```

### The script language

Commands are separated by ` ; ` (a space each side) and words by spaces (U+0020 only: a no-break space is part
of a word or text). Coordinates are screen points,
durations seconds, numbers plain decimals (`12`, `-3.5`) with at most 6 decimal places. Coordinates lie within
-10000 to 10000, distances 0 to 10000, durations and mark times 0 to 600 s, a drag velocity above 0 and up to
100000: the runner turns durations into sample counts and traps on a number out of range. It is the harness's
own language: bare points and a `wait` command, not the `drive` command's units or verbs.

| Command | Does |
|---|---|
| `app <bundle>` | address an app without bringing it forward |
| `activate <bundle>` · `launch <bundle>` · `home` | bring an app forward, relaunch it, go to the home screen |
| `guard <bundle>` | abort the run now and at any later input unless this app is frontmost; it stays in effect for the rest of the script (`guard com.apple.springboard` for input on the home screen) |
| `wait <s>` · `shot <name>` · `tree <name>` · `state` | pause, screenshot, accessibility tree with frames, log the app's state |
| `frame <text>` · `exists <text>` · `value <id>` | log frames of elements whose label contains the text; whether a label exists; an element's value |
| `tap <x> <y>` · `press <x> <y> <s>` · `tapid <id>` · `taplabel <text>` · `tapcontains <text>` · `type <text>` | simple input |
| `drag <x0> <y0> <x1> <y1> <press s> <velocity> <hold s>` | XCTest drag |
| `path <x0>,<y0> <segments>` | one finger at 60 Hz: `m:x,y,s` linear move, `e:x,y,s` ease-out move, `M:x,y,s` endpoint only, `h:s` hold sampled at 30 Hz, `H:s` hold as one point, `shots:t,...` and `trees:t,...` at seconds into the path, named `path-<command>-<mark>-at<ms>ms` and `pathtree-<command>-<mark>-at<ms>ms` (see below) |
| `pinch <cx> <cy> <d0> <d1> <s>` | two-finger horizontal pinch |
| `clock start` · `clock stop` | start or remove the clock tile from the host app, then return to the app in use |

A path's marks are attachments named `path-<command>-<mark>-at<ms>ms` (shots) and
`pathtree-<command>-<mark>-at<ms>ms` (trees). `<command>` is the command's number in the script the runner
gets, counted from 1: the canonical `script`, which has no empty commands. `<mark>` counts from 0 over the
shots and trees together, sorted by time, shots before trees at the same time: `shots:0.5 trees:0.2` gives
`pathtree-1-0-at200ms` and `path-1-1-at500ms`. `<ms>` is the time in whole milliseconds, rounded half up
(`0.0005` gives `at1ms`); the name has no dot, because XCTest keeps the part of a name after its last dot apart
as a file extension. `pathMarks(parsed.commands)` lists every mark with its command, kind, time and name, in
the order the runner takes them.

Every input command (`tap`, `press`, `drag`, `path`, `pinch`, `tapid`, `taplabel`, `tapcontains`, `type`)
checks the guard first. `clock` is exempt: it taps the host app's own buttons and returns to the app in use, so
`activate <bundle> ; clock start ; guard <bundle>` keeps the guard right after the app comes forward. The app in
use is the one the last `app`, `activate` or `launch` named (the home screen before any): `home` does not
change it, so `activate <bundle> ; home ; clock start` returns to `<bundle>`, not to the home screen.

**Errors** (nothing runs): an unknown op or path segment, a wrong number of arguments, a number the runner
cannot read (`.5`, `1e3`, `NaN`, `0x10`, a negative duration, a velocity of 0) or that is out of range or has
more than 6 decimal places, a malformed bundle id, a shot or tree name that is not a plain file-name word, `;`
not written as ` ; `, a line break, tab or other control character, `shots:` or `trees:` given twice, a script
with no commands (empty, or only separators and spaces), a space that the runner would read as part of the
character next to it (see below), and a guard certain to abort the run: a `guard`, or input under a guard, while the script has just made
another app frontmost (`home`, `activate`, `launch`, or `clock` returning to the app in use). After other
input the frontmost app is unknown, and the runner's own check decides. Each message names the command number
and the token.

**What the language cannot address**: text containing `;` (a `taplabel Save; draft` is always an error) and an
accessibility id or bundle id containing a space (`tapid` and `value` take one word), because the runner splits
on them; give such elements an identifier without either. The runner splits words on whole characters (grapheme
clusters), and a space joined with what follows it, such as a combining accent, a zero-width joiner, a
variation selector or a skin-tone modifier (or with a prepended mark before it), is no word break there: text
that starts with such a character after the op (`taplabel ́Accent`), such a character between other arguments,
and a command that ends in a prepended mark before ` ; ` are errors. Inside text they are fine, because the
runner joins the words back. A leading byte-order mark is dropped from `script` with a warning. Messages show a token cut to 40 characters, with invisible characters written as escapes.

**Warnings**: `activate` or `launch` not followed by `guard` (`clock` in between does not count, nor does a
guard already in effect on the same app; a guard on another app right after it is the error above), input with
no guard in effect, a repeated shot or tree name, a shot or tree name starting `path-` or `pathtree-` (the path
marks' names) or holding a dot (the result bundle splits it off as an extension), a path that never moves or
holds, a move, hold or pinch of 0 s (the runner gives its points the same time as the ones before), a path
longer than 600 s in all, path marks after the lift, an empty command between separators, runs of spaces inside
text (the runner reads them as one), and a canonical script over 256 KiB: it reaches the runner in an environment variable, and the system bounds all
variables and arguments of a process together (1 MiB on macOS), so split a longer one into several runs.

`script` is the canonical form (single spaces, and numbers written plainly, inside a path's tokens too: `010`
as `10`, `-0` as `0`); send that, not the raw input. Parsing is linear in the script's length. `parseScript` parses it once more
and holds it to the same commands. `formatScript` builds it from commands made in code and refuses what would
not parse back to the same commands, such as text containing ` ; ` or a run of spaces, or a number with no
plain decimal of at most 6 decimal places (`1e-7`, `1e21`, `0.1 + 0.2`: round it first), a number given as a
string or a name given as a number. Its message names the command and the argument. It throws a `TypeError`,
not keel's invariant error, because the package is a leaf with no keel dependencies. It returns only the text:
to see the warnings (no guard, a repeated name), pass that text to `parseScript`.

### Building and running (the caller's part)

1. Copy `HARNESS_DIR` into `<cache>/measure-harness/src`; xcodegen writes `Measure.xcodeproj` beside the spec,
   and the installed package must stay untouched.
2. `xcodegen generate` with `MEASURE_BUNDLE_PREFIX` (a reverse-DNS prefix of the user's own; the targets add
   `.host` and `.uitests`) and `MEASURE_TEAM` (the signing team) in the environment. Neither has a default.
   xcodegen does not notice an unset variable; the host app's first build step does, and stops the build with
   `error: MEASURE_BUNDLE_PREFIX is not set` (or `MEASURE_TEAM`).
3. `xcodebuild build-for-testing` and `test-without-building` in the desktop session, with the canonical
   script in `TEST_RUNNER_MSCRIPT`. The runner's lines start with `MLOG`; screenshots, trees and the screen
   recording are test attachments of the result bundle.
4. `xcrun xcresulttool export attachments` writes each attachment under a generated file name
   (`<id>.png` for a shot, `<id>.txt` for a tree) and a `manifest.json` beside them. There each attachment's
   `exportedFileName` is the file, and `suggestedHumanReadableName` is its name followed by `_0_<id>` and the
   extension: `path-2-1-at100ms_0_<id>.png`. Strip that suffix to match a name from `pathMarks` or a `shot`.

```sh
export MEASURE_BUNDLE_PREFIX=com.example.measure MEASURE_TEAM=<your team id>
src=<cache>/measure-harness/src
rm -rf "$src" && mkdir -p "$src" && cp -R "<HARNESS_DIR>/." "$src"
(cd "$src" && xcodegen generate)
xcodebuild build-for-testing -project "$src/Measure.xcodeproj" -scheme Measure \
  -destination "id=<device id>" -derivedDataPath <cache>/measure-harness/build -allowProvisioningUpdates
TEST_RUNNER_MSCRIPT="<parsed.script>" xcodebuild test-without-building -project "$src/Measure.xcodeproj" \
  -scheme Measure -destination "id=<device id>" -derivedDataPath <cache>/measure-harness/build \
  -resultBundlePath <run>/result.xcresult | grep '^MLOG'
xcrun xcresulttool export attachments --path <run>/result.xcresult --output-path <run>/attachments
```

To check that the sources compile without a device or a signing team, build unsigned for a simulator; the
bundle prefix is still required, the team is not:

```sh
(cd "$src" && MEASURE_BUNDLE_PREFIX=com.example.measure xcodegen generate)
MEASURE_BUNDLE_PREFIX=com.example.measure xcodebuild build-for-testing -project "$src/Measure.xcodeproj" \
  -scheme Measure -destination "generic/platform=iOS Simulator" -derivedDataPath <cache>/measure-harness/sim \
  CODE_SIGNING_ALLOWED=NO
```

### Calibration page

`CALIBRATION_PAGE_DIR/index.html` is one self-contained file. iOS Safari cannot open a `file://` path inside
`node_modules`, so serve the folder on the local network (`python3 -m http.server 8000 --directory
<CALIBRATION_PAGE_DIR>`, then open `http://<computer's address>:8000/` on the phone) or copy the file to the
phone. The page hands back one JSON object: `version`, `tool`, `timestamp`, `env` (viewport, screen, safe
area, colour scheme and other preferences), `type` (Dynamic Type sizes), `colors`, `tests` (raw taps, swipes
with their traces, holds and reach points) and `summary` (median and range per test). Swipe velocities
(`peakVelocityPxS`, `releaseVelocityPxS`) are `null` when the pointer samples were too far apart to measure
them. The package exports no TypeScript type for this object.

### Analysis

```sh
uv run --script "$ANALYZE_PY" clock <run>/recording.mp4 --out <run>/frames [--roi x0,y0,x1,y1]   # true time per frame
uv run --script "$ANALYZE_PY" track <run>/frames --line y=<row>|x=<column> [--range a,b] [--edge rise|fall]
    [--pick first|last] [--channel luma|r|g|b] [--thresh 0.5]
uv run --script "$ANALYZE_PY" fit <run>/frames/track.csv [--from t0] [--to t1] [--target v] [--min-travel 1]
```

`--roi` is the search area for the clock tile in video pixels (default: the top 30 % of the frame). `track`
looks along one row (`y=`) or column (`x=`) of every frame, within `--range a,b` (pixels along that line,
`0 <= a < b`), for where brightness (`--channel luma`, the default, or one colour channel) crosses `--thresh`
(above 0, up to 1; default 0.5) rising or falling, and keeps the first or last such edge. `fit` takes the
`clock_s` and `value` columns, or the first and last columns of another CSV. A row whose time or value cell is
empty or `nan` (missing data, as `numpy.savetxt` writes it) is skipped; `inf` or text stops with the line.
`--target` fixes the resting value, and a window whose values move less than `--min-travel` (above 0; default 1,
a video pixel) is refused rather than fitted. `--from` must come before `--to`.

Window the fit at the start of the motion: `--from` at the first sample that has moved (read it from
`track.csv`), `--to` where it has settled. Any state of a spring starts a spring, so a window from a moving
sample holds only the motion; a still sample before it adds a stretch no spring passes through and distorts the
fit, down to the sign of the initial velocity. When the fit error exceeds 5 % of the travel, or the fit is
refused at its limits, `fit` names the time the values start to move as the `--from` to try. `start` and
`initial velocity` are the value and its rate of change per second at the window's first sample, in the
values' units (video pixels for `track.csv`): positive while the value grows, so a motion towards larger x or y
starts with a positive velocity. The solver
tries response 0.03 to 3 s and damping 0.05 to 3; a fit that ends on one of those limits is refused, because
the motion is then no spring it can describe (a linear slide, an eased curve, two motions in one window).
A damping beyond SwiftUI's bounce range (-1 to 1) is printed as such.

`clock` writes `frames.csv` and prints the frame gap and how far video time is off; `track` writes
`track.csv`; both refuse an output folder inside the installed package. `clock` replaces only its own
numbered frames there (`f_<number>.png`; a file such as `f_notes.png` stays), read back in frame-number order,
and removes the `frames.csv` and `track.csv` made from the frames it replaces, saying so for `track.csv`. A frame whose clock reading disagrees with its
neighbours is left blank with a warning; it never shifts later frames. Pixel values are video pixels, not points.
ffmpeg and ffprobe run with argument lists, never through a shell, and with time limits scaled to the video's
length (about 20 times what extraction took here); past a limit `clock` stops with a message, and a failing tool's
last line of output is shown. One `clock` or `track` run holds its folder (through `.analyze.lock` there); a
second run on the same folder stops at once, a `track` on a folder that `clock` is still writing included. Bad
input stops with a one-line message: a bad argument (named with its subcommand, without the usage block), a
missing video, an `--out` that names a file (such as the video, with the arguments swapped), a video of fewer
than 5 frames, a missing `frames.csv`, a line or range outside the frame, a cell that is not a finite number, a
`--from` after `--to`. Ctrl-C stops with one line too. Each run through `uv run` takes about a second to start;
the first one resolves the pinned wheels. A supervisor that stops a run signals its process group: `uv run`
does not pass a SIGKILL on, and the analyzer would hold the folder until it finishes. `track` keeps the previous
`track.csv` when it finds the edge on no frame.

## Seams

None owned, no runtime dependencies. The bundle prefix and the signing team are supplied at setup through the
two environment variables (a caller reads them from its machine configuration); the build cache belongs
under `<cache>/measure-harness/` and run artifacts in the caller's scratch folder.

## Testing

The tests live in the repository, not in the published package.

- `test/script.test.ts`: tables over every op (valid form, one argument too many, one missing, with the text
  a text op keeps), numbers the runner would crash on (huge, out of range, too many decimal places, in every
  argument and path segment) and the edge values that keep their value through `script`, separators and
  spacing (a script of only separators, a no-break space, the size warning, long runs of spaces parsed in linear
  time), the characters that join a space
in the runner's word split, path segments, their canonical numbers and the warnings on 0 s motions, guard
  warnings and the guards certain to abort, `clock` between activate and guard, path mark names and `pathMarks`,
  dots in attachment names, `formatScript` and its messages, `TypedHarnessCommand`'s compile-time checks, and input that is
not a script.
- `test/assets.test.ts`: the asset paths resolve; the parser's op list equals the runner's `case` labels and
  its path segments the runner's; the runner names and orders path marks as `pathMarks` does; every input op checks the guard in Swift; the tile geometry in analyze.py
  equals PipClock.swift; the spec takes the prefix and team from the environment only; the shipped assets
  carry no absolute path, device identifier (both UDID forms, UUIDs), literal team or bundle prefix, or
  reverse-DNS name other than the system home screen's, with the scan itself tested on sample identifiers; the
  spec's build step stops on an unset prefix or team, and lets an unsigned build go on without a team; the calibration page reports an unmeasurable swipe
  velocity as unknown and offers Skip on a test step until the test has recorded something.
- `test/analyze_test.py` (`uv run --script packages/measure-harness/test/analyze_test.py`): clock reading on
  synthetic frames drawn exactly as the host app draws the tile, placed at odd positions and scales with
  blur, noise, a green switch track and magenta content in the search area, and covered frames; the partial
  sweep that sends a bracket-only decoder a ninth of the travel off without a warning; the same case without a
  visible tile edge, which must warn; the unwrap across the 10 s turn, a misread frame, a misread first frame
  and a covered stretch; edge tracking; the spring fit, its refusal of motion that pins the solver at its limits (a linear slide, an eased curve)
  and its warning, with the onset time, for a flat stretch before the motion; a window from the first moving sample
  fitting better than one from the last still sample; `nan` cells skipped and `inf` cells named; that only its own numbered frames
  and the results made from them are removed, frames sort by
  number, ffmpeg and ffprobe get time limits, and nothing is written inside the package; a bar on a half pixel
  over a dark screen is not taken for the tile's edge; `fit` refuses a window without movement; the command-line
  arguments (`--thresh` included, through the real command line), a video of too few frames, a second run on
  one folder (a `track` during a `clock` included), an `--out` that is a file, a reversed window and a failing
  tool give one-line messages. The first run
  downloads the pinned wheels; later runs are offline.
- Not covered here: the Swift sources compile (checked by an unsigned build for a generic simulator), but no
  test runs them on a device. Decoder changes still need a check against a fresh real recording of the host
  app's specimen screen; no real recording is committed.

## Lessons

- Recorder timestamps drift when the screen is idle (1.5 times was measured), so time is read from the clock
  tile in the recording, never from the video's timestamps.
- A frame pins the tile's left edge only up to a multiple of travel / 9. Bracketing it from the extreme bar
  positions alone fails silently when the bars did not sweep the whole tile; the decoder now keeps every bar
  inside the tile, uses the tile's own edge when it is visible, and warns when it cannot decide. Record at
  least 2 s with the clock visible, over a light background.
- Put `guard <bundle>` right after `activate`, so input never lands in the wrong app, and read coordinates
  from `tree` and `frame` first: never tap a guessed position.
- Screenshots through the test runner omit the keyboard; use the device's own screenshot for keyboard
  evidence.
- Signing needs the login keychain, which is unlocked only in the desktop session: a build or run started
  outside it fails with `errSecInternalComponent`.
- The first UI-automation launch on a device can stop at a passcode prompt, which a person at the device
  answers.
- A capture records whatever is on screen, notifications included: blur private content before a capture is
  shared, and keep raw runs out of repositories.
- At about 30 frames a second a fast settle has a handful of samples: report the tolerance `fit` prints.
  Haptics and anything faster than the frame gap cannot be measured this way.

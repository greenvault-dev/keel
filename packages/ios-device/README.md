# @keel-kit/ios-device

## Purpose

Drive a leased physical iPhone or iPad from macOS. WebDriverAgent (WDA) handles repeated input and accessibility queries. CoreDevice handles app management and capture. The signed XCTest measurement harness runs independently of WDA.

## Install

Use Node 22.18 or newer. Install this package beside `@keel-kit/drive-cli` and its peers. The adapter needs `@keel-kit/drive`, `@keel-kit/proc`, `@keel-kit/measure-harness`, `@keel-kit/base`, `@keel-kit/log` and `@keel-kit/result`. Pin exact versions in applications. The testing kit also needs `@keel-kit/contract-kit`.

Use a paired device with Developer Mode enabled and a selected Xcode with `devicectl` JSON output to stdout. Xcode 27.3 supports this interface. Prepare signing in the desktop session. The adapter uses existing signing settings and never changes provisioning. Install XcodeGen for harness setup. Use separate derived data directories for WDA and the harness.

Keep machine values in `<config>/drive.json`. Set `aliases` to a map from alias to exact UDID. Set `runner.project` to the absolute path of WebDriverAgent.xcodeproj and `runner.derivedData` to its build directory. The default `runner.port` is 8100. Configure `signing.team` and a reverse-DNS `signing.bundlePrefix` for the harness. Its cache defaults to `<cache>/measure-harness`, overridden by `harness.dir`. Use a private writable cache.

## API

Announce the device and purpose before claiming. Run commands from one stable process owner. Give concurrent sessions distinct `KEEL_DRIVE_HOLDER` values and use the same state directory. A claim binds both the logical holder and the owner process. Stop sessions before releasing.

```sh
export KEEL_DRIVE_DEVICE=sample
drive claim sample --minutes 15 --reason measurement
drive doctor phone
drive phone build-runner
drive phone runner status
drive phone start --as probe --app com.example.sample
drive tree --on probe
drive tap id=field --on probe
drive type sample --replace --on probe
drive wait text=sample --on probe
drive shot result --on probe
drive stop --on probe
drive release sample
```

Check who owns a ready runner before use. Starting adopts a ready WDA, reusing its session when present. Stop reports an adopted runner as kept. For a separate persistent runner use `drive phone runner start --shared --reason TEXT` and `drive phone runner stop --shared --reason TEXT` under the same lease. This uses a supervisor named `runner-ALIAS` by default. An external lease returns `RUNNER_SHARED`. The shared flag never overrides a lease. An absent lease returns exit 10. A lease is local coordination between cooperating clients.

Use screen points (`pt:X,Y`). Tap supports `--hold MS`. Drag accepts `--press MS`, `--ms MS` and `--hold MS`. Pinch takes a center and scale. The driver reports taps as unverified. Type uses WDA keys, compares the focused field before and after input, and reports `TYPE_MISMATCH` on unexpected read-back. Masked fields, placeholders and selections can prevent verification. Check the field before retrying. Use `key Home`, `open BUNDLE`, `tree`, `measure`, `state` and native waits. Web-only verbs and scroll are unsupported.

| One-shot command after `drive phone` | Effect |
| --- | --- |
| `install PATH` or `uninstall BUNDLE` | Install the app or remove it and its data |
| `launch BUNDLE [--arg ARG...]` | Terminate any existing instance, launch and return its pid |
| `terminate PID` | Wait for that process to terminate |
| `copy-to BUNDLE SOURCE DESTINATION` | Copy into the app data container |
| `copy-from BUNDLE SOURCE NAME` | Copy a file from the container into scratch |
| `record SECONDS [NAME]` | Save an MP4 under scratch, bounded by the lease |

### Measurements

Stop WDA before using XCTest. With the lease still active, run `drive harness setup` from the signed-in desktop. Use a fresh name per run. For example, `drive harness run first 'activate com.example.sample ; guard com.example.sample ; shot specimen ; tree layout'`. Scripts use the measure-harness grammar and bare screen points. The runner receives only the canonical script. Each run requests a screen recording, keeps system and user attachments, and writes the result bundle, script log and exported attachments under `<scratch>/NAME.run`. Use the export manifest to map attachment ids to names. Treat these files as sensitive. `drive harness calibrate` stages the static calibration page under scratch for a trusted local server. `drive harness analyze clock|track|fit -- ARGS` runs offline with a prepared uv cache.

Device support varies even when the command exists in Xcode. On iOS 26.7.3 over Wi-Fi, CoreDevice refused screenshot capture with error 1001. `drive shot` returns `UNSUPPORTED` in that case. Use the harness example above for an XCTest screenshot. Direct screenshots always use CoreDevice.

## Seams

`IosDeviceDriver.start` takes a current proc lease, its `stateDir`, scratch path, `Exec`, runner and owner. Pass `owner: "detached"` for in-process ownership and always call `close()` in a finally block. The CLI keeps that process inside a proc supervisor. For a supervisor claim, register `runnerStopper` in the same process that owns the runner. `wdaRunner` takes the project, derived data, environment, Exec and optional port and logger. `appiumCaps` adds a tunnel URL to caller-supplied capabilities. Resolve a fresh address with `tunnelAddress` for each connection.

`buildRunner`, `harnessSetup` and `harnessRun` accept a bounded `GuiLauncher`. The default `guiLauncher` checks the current launchd domain before invoking tools. Outside Aqua, use the signed-in desktop. `listDevices`, `resolveDevice`, `tunnelAddress` and `capture` are low-level primitives. Their caller supplies a trusted Exec, verifies the lease and chooses safe output paths. The driver and CLI perform these checks for ordinary operations.

## Testing

Use `runnerContract`, `guiLauncherContract`, `describeGuiLauncherConformance` or `describeRunnerConformance` from `./testing`, `FakeRunner` from `./testing/runner` and `FakeGuiLauncher` from `./testing/gui-launcher`. The driver also runs drive's conformance kit. Fixtures use synthetic identities. Real-device checks require a separate announced session.

## Lessons

A working tunnel can change address during a session. Resolve it again for each operation. A ready server does not prove process ownership. For an owned runner the adapter checks WDA session identity, requests shutdown, stops its own process group and verifies that the endpoint has closed. The host deadline is the remaining lease at startup capped at one day. Renewing a lease does not extend an existing runner's deadline.

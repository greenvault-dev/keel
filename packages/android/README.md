# @keel-kit/android

## Purpose

Use adb to drive one leased Android device or an already running emulator. The driver installs apps, opens launcher activities, verifies permissions, appends settings, runs shell commands and captures evidence. It leaves the device running.

## Install

Install `@keel-kit/android` beside `@keel-kit/drive-cli` and its peers. Put adb from Android SDK Platform-Tools on PATH. The optional signature-mismatch recovery also needs `apkanalyzer` from Android SDK Command-Line Tools.

Configure a local alias under `aliases` in `<config>/drive.json`. Its value is the exact serial from `adb devices -l`, including the port for a wireless connection. Use a single stable parent process and a distinct `KEEL_DRIVE_HOLDER` per caller. Obtain consent before taking a lease.

## API

Set `KEEL_DRIVE_DEVICE` to the alias or pass `--device ALIAS` before the shell separator. Keep the claim, commands, stop and release in the same shell.

```sh
export KEEL_DRIVE_DEVICE=demo
drive claim demo --minutes 10 --reason "Check a disposable build"
drive doctor android
drive android install build.apk
drive android start --app example.app --as check
drive wait frontmost=example.app --on check
drive shot home --on check
drive key BACK --on check
drive open example.app --on check
drive logs --since 0 --on check
drive state --on check
drive stop --on check
drive release demo
```

The following commands use the same lease independently of a named session. Use settings and grants only on a device you can change.

```sh
drive android launch example.app
drive android grant example.app android.permission.CAMERA
drive android shell -- getprop ro.build.version.sdk
drive android settings-append secure enabled_accessibility_services example.app/.ExampleService
```

- `install` tries an update that preserves data. Only a signature mismatch with explicit `--reinstall` triggers uninstall and retry. **Uninstall deletes app data.** The APK manifest identifies the package to remove.
- `grant` reports `granted` and `refused` after reading back the active user's permissions. `settings-append` adds a single entry to a colon-separated secure, global or system list and returns `changed`.
- `shell` quotes each argument for the device shell and returns its exit `code` and redacted `out`. Use trusted commands. Screenshots, logs and arbitrary command output may contain sensitive content beyond recognized credentials.
- `logs` returns the latest window with increasing marks. Use the last mark with `--since`. The estimated 500-entry budget can lose lines between reads on a busy device. Screenshots are PNG files in drive scratch.
- `tap`, `type`, `drag`, `tree` and the other verbs outside `capabilities` return `UNSUPPORTED` (exit 7). The only wait condition is `frontmost=PACKAGE`. A missing lease or pending trust prompt exits 10.

## Seams

The Node entry exports `AndroidDriver`, `androidStopper`, `listDevices`, `resolveDevice`, `classifyInstall`, `appendToList`, the CLI adapters and their types. Discovery returns raw serials for selection. Keep them out of human output. Pass `aliases` with `device: { alias }` to resolve configuration, or select by serial.

```ts
import { AndroidDriver } from "@keel-kit/android";
import { systemClock } from "@keel-kit/base";
import { boundedExec } from "@keel-kit/proc";

const exec = boundedExec({ clock: systemClock(), env });
const started = await AndroidDriver.start({ lease, stateDir, scratch, exec });
if (started.ok) {
  const driver = started.value;
  try {
    await driver.open({ app: "example.app" });
    await driver.shot();
  } finally {
    await driver.close();
  }
}
```

Supply a current proc lease, its absolute state directory and an existing scratch directory. A supervisor can be passed as `owner` in place of `stateDir`. Register `androidStopper` for `android-device` in the supervisor module and run supervisor cleanup after close. The CLI runs the driver inside the supervisor and owns its claim. The stopper ends the session and proc drops the hold. Release the lease separately.

## Testing

Run `pnpm exec vitest run packages/android packages/drive-cli` from the workspace. Driver and stopper contracts run against proc's fake Exec and an isolated lease store. No Android installation is needed for these tests.

## Lessons

A launcher intent may resolve and still fail to start implicitly, so the driver opens the resolved component explicitly. A successful grant command can leave a permission unset. Teardown never uninstalls an app or shuts down an emulator.

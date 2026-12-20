# @keel-kit/drive-cli

## Purpose

Run a browser check, keep a named browser for several commands, or give a bounded script a CDP endpoint. Drive commands print one JSON envelope per invocation. The standalone `drive --version` flag prints the installed drive-cli package version as plain text. Exit codes come from `@keel-kit/drive`.

## Install

Install `@keel-kit/drive-cli` and its peers, including the browser package's Playwright peer. Run `drive doctor web` to inspect installed channels. With `--fix` it can install the Chromium revision pinned by Playwright. The optional measure-harness package provides offline video analysis.

## API

```sh
drive web start http://127.0.0.1:3000 --as page --preset desktop
drive tree --on page
drive tap 'role=button:Save' --on page
drive wait 'text=Saved' --on page
drive shot saved --on page
drive run inspect.mjs --on page -- argument
drive status
drive stop --on page
drive check http://127.0.0.1:3000 --wait 'visible=text-is=Save' --preset desktop --preset phone
drive measure --url http://127.0.0.1:3000 'css=main'
```

Choose a visible element that appears when your screen is ready. Here the Save button marks that point. Without a wait, a client-rendered page can still be blank at capture. By default, success means the requested wait and capture completed with no reported console errors or HTTP responses of 400 or above. Inspect the image to confirm its contents.

Omit `--on` for a single live session. Without `--on`, run creates a fresh browser, optionally with `--url`. Use `--serve NAME` to start a configuration from the project's `.claude/launch.json` and use its URL when no URL is given. Checks require loopback by default. Opt into remote checks with `--allow-remote`. A failing page makes check fail unless `--no-fail` is set. Use `--dark` and `--wait CONDITION` to capture a specific state.

Live sessions also accept open, type, key, drag, scroll, measure, logs, requests, trace start/stop, state and eval. Locator and wait syntax comes from drive. Use `--into LOC` for typing, `--since MARK` for logs and requests, and `--expect CONDITION` for measurements. A pinch requires a supporting target. Use `--profile DIR` only with a dedicated test profile. `--attach EP` disconnects on stop. Fresh sessions accept repeated `--extension DIR` and `--switch NAME`.

Run trusted .mjs, .ts or .py files with `drive run SCRIPT -- ARGS`. Children get `KEEL_DRIVE_CDP` and `KEEL_DRIVE_SCRATCH`. In Python import `cdp_endpoint` and `scratch_path` from `keel_drive`. Node scripts use the environment directly. The default script deadline is 120 seconds. Set `--timeout` in milliseconds before the separator. Logs and requests cover the CLI page only. A script that creates pages must record those pages itself. Scripts run with local user permissions.

## Seams

`main(argv, env)` takes arguments without the executable name and returns the exit code. The optional third argument replaces output and driver creation for tests. `listSessions(stateDir)` takes the drive state folder, normally `<state>/drive`. Keep session metadata local. The proc supervisor owns the private socket, browser and launched service, checks owner liveness and expires idle sessions after 30 minutes by default. Set `--ttl` in minutes at start. Use `stop --mine` for the current process owner or `status --fix` to reclaim dead supervisors through proc's name lock.

Configure aliases in `<config>/drive.json`. Use `drive claim ALIAS --minutes 10 --reason TEXT` and `drive release ALIAS` for time-boxed proc leases. Set a distinct `KEEL_DRIVE_HOLDER` per session when several callers share an owner. A device command without its lease exits 10. Install the optional `@keel-kit/ios-device` peer for physical iOS. Use a single stable parent process for the claim, commands and release. A matching holder name alone cannot transfer the lease. Target commands load adapters lazily. Physical harness operations also need the device adapter. `drive harness analyze clock|track|fit -- ARGS` runs the optional analysis script with uv's offline cache.

### iOS Simulator

Install the optional [ios-sim adapter](../ios-sim/README.md). Run `drive doctor sim`, then `drive sim start --url http://127.0.0.1:5173/ --as demo` with a local app running. Use the same session verbs as web and finish with `drive stop --on demo`. Simulator points require an explicit css or pt unit. Use `--app BUNDLE` instead of a URL for native controls.

### Physical iOS

Set `KEEL_DRIVE_DEVICE` to an alias or pass `--device ALIAS`. After claiming, run `drive doctor phone`, build with `drive phone build-runner` in the desktop session, and use `drive phone start --as probe`. Use `drive tree --on probe` and `drive stop --on probe`. A ready runner is adopted and kept. Device operations include install, uninstall, launch, terminate, copy-to, copy-from and record. See the [physical iOS guide](../ios-device/README.md) for machine configuration, runner handback, input and harness measurements. If CoreDevice refuses a screenshot, use the separate XCTest harness after stopping WDA.

### Android

Install the optional [Android adapter](../android/README.md) and put adb on PATH. Set `KEEL_DRIVE_DEVICE` to a configured alias or pass `--device ALIAS` before the shell separator. Use the same caller and lease for discovery and commands.

```sh
drive claim demo --minutes 10 --reason "Inspect a test app"
drive doctor android --device demo
drive android shell --device demo -- getprop ro.build.version.sdk
drive android start --device demo --app example.app --as probe
drive wait frontmost=example.app --on probe
drive shot --on probe
drive stop --on probe
drive release demo
```

Use `drive android --help` for one-shot install, launch, grant and settings commands. On a signature mismatch, explicit `--reinstall` deletes app data. Named sessions support open by package, key, wait for the foreground app, shot, logs and state. Stop the session before releasing the lease.

## Testing

Use `describeCliConformance` from `./testing` with a driver factory and contract-kit. The entry re-exports drive's FakeDriver. From the package folder run `python3 -m unittest discover -s test -p '*_test.py'` to exercise the helper.

## Lessons

An open port alone does not establish process ownership. Use launch configurations so the session can report server exit and tear down its own groups. Treat screenshots, script output, browser profiles and evaluated page content as sensitive.

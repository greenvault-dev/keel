# @keel-kit/ios-sim

## Purpose

Drive an iOS Simulator from macOS. A named session owns its inspector connection and shares a simulator boot with other sessions in the same drive state directory. A simulator that was already running stays up. Use separate simulators for simultaneous foreground input.

## Install

Install this package beside `@keel-kit/drive-cli`. Pin matching releases of `@keel-kit/drive`, `@keel-kit/proc`, `@keel-kit/file-lock`, `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log` and Zod. The conformance kit also needs `@keel-kit/contract-kit`. Use Node 22.18 or newer, Xcode with an installed iOS runtime, axe on PATH and Python 3 with the standard library. The WebKit bridge speaks directly to the simulator socket.

## API

Start a local web app first. Use an exact URL that responds without a redirect. Keep the same state directory across commands.

```sh
drive doctor sim
drive sim start --url http://127.0.0.1:5173/ --as preview
drive tree --on preview
drive tap id=title --on preview
drive wait keyboard=up --on preview
drive type Harbor --via keys --on preview
drive shot --on preview
drive stop --on preview
```

Choose a device with `--device NAME --runtime 26.5` or the simulator section of drive.json. Otherwise the newest available runtime wins, then a Pro model. Use `--app BUNDLE` with repeated `--arg` for native launch. The inspector binds to web content opened with `--url`. Keep that page visible. Use explicit screen points (`pt:100,200`) for native targets or page coordinates (`css:100,200`) on an unzoomed page. Calibration touches a temporary shield on the page before aiming a CSS tap. A native tap without observable page feedback is unverified.

`--via set` uses the focused web field's setter. `--via keys` taps the software keyboard using its accessibility tree. Inspect the active layout with `drive keyboard map` and choose a prediction by label or zero-based index with `drive predict`. `drive keyboard reset` and `drive doctor sim --fix` opt into the software keyboard preference. Relaunch the viewer if requested. Neither clears learned words. The key planner targets the English system keyboard.

```ts
import { SimDriver } from "@keel-kit/ios-sim";

export async function inspect(scratch: string, stateDir: string) {
  const started = await SimDriver.start({ scratch, stateDir });
  if (!started.ok) return started;
  try {
    return await started.value.tree();
  } finally {
    await started.value.close();
  }
}
```

Pass absolute directories. The Node API also provides install, copyTo and copyFrom for an app's data container. Copy destinations must be new files. Pinch, trace, logs and requests return UNSUPPORTED.

## Seams

Inject Exec for command fixtures. RdpTransport carries inspector frames and signals closure. The default helper uses stdin and stdout and exits on EOF. A session's proc owner tracks managed boots. The last holder shuts down only a managed simulator.

## Testing

Use `describeRdpConformance` from `@keel-kit/ios-sim/testing` with `FakeRdp` from `@keel-kit/ios-sim/testing/rdp`. The package also runs the shared driver contract with injected commands.

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeRdpConformance } from "@keel-kit/ios-sim/testing";
import { FakeRdp } from "@keel-kit/ios-sim/testing/rdp";

describeRdpConformance(() => new FakeRdp(), vitestApi);
```

## Lessons

A layout node may remain in the tree below the visible screen. Web keyboard detection also checks the visual viewport. The simulator inspector lists frame targets alongside page targets. Only the chosen page receives evaluations.

# @keel-kit/measure-harness

## Purpose

On-device measurement assets with a small TypeScript entry: a signed XCTest host app and UI-test runner that execute a command script, a calibration page, and the video analysis that reads an on-screen clock and fits motion. `parseScript` validates a script before the expensive build and run.

## Install

```sh
pnpm add -D @keel-kit/measure-harness
```

The harness needs Xcode and xcodegen; the analysis needs uv. Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/measure-harness` | node | HARNESS_DIR, CALIBRATION_PAGE_DIR, ANALYZE_PY, HarnessCommand, parseScript |

The assets ship beside the code: `harness/` (the XCTest host app and UI-test runner, an xcodegen spec), `calibration/` (the hand-calibration page) and `analyze/` (the video analysis, a uv script). They are reached through the constants, not through export entries.

## Seams

None owned. The bundle prefix and the signing team are supplied at setup; the build cache and run artifacts live outside the package.

## Testing

parseScript tables cover every command, bad spacing around `;` and a missing guard after activate. The analysis is tested on synthetic frames.

## Lessons

- Recorder timestamps drift, so timing is read from an on-screen clock in the recording.

import { fileURLToPath } from "node:url";

// src/ and dist/ both sit one level below the package root, so these resolve the same from the
// TypeScript source and from the built JavaScript.

/**
 * The XCTest host app and UI-test runner: `project.yml` (xcodegen), `Host/` and `UITests/`.
 * Read-only: copy it into `<cache>/measure-harness/` and generate and build there. The bundle
 * prefix and the signing team reach xcodegen as the environment variables named in `HARNESS.env`.
 */
export const HARNESS_DIR: string = fileURLToPath(new URL("../harness", import.meta.url));

/** The hand-calibration page (`index.html`): a static page with no network calls of its own. */
export const CALIBRATION_PAGE_DIR: string = fileURLToPath(
  new URL("../calibration", import.meta.url),
);

/**
 * The video analysis, a uv script: run `uv run --script <ANALYZE_PY> clock|track|fit ...` and
 * give it output folders outside the package.
 */
export const ANALYZE_PY: string = fileURLToPath(new URL("../analyze/analyze.py", import.meta.url));

/** Facts of the harness sources that a caller building or running it needs. */
export const HARNESS = {
  /** The xcodegen spec inside HARNESS_DIR. */
  spec: "project.yml",
  /** What `xcodegen generate` writes beside the spec. */
  project: "Measure.xcodeproj",
  scheme: "Measure",
  hostTarget: "Host",
  testTarget: "UITests",
  /** Appended to the bundle prefix: the host app and the runner. */
  bundleSuffix: { host: ".host", uitests: ".uitests" },
  /** Environment variables the spec expands; both are required, neither has a default. */
  env: { bundlePrefix: "MEASURE_BUNDLE_PREFIX", team: "MEASURE_TEAM" },
  /** Passes the script to the runner (`xcodebuild test-without-building` strips `TEST_RUNNER_`). */
  scriptEnv: "TEST_RUNNER_MSCRIPT",
  /** Every runner log line about the script starts with this word. */
  logPrefix: "MLOG",
  /** The folder under keel's cache directory for the copied sources and the build. */
  cacheDir: "measure-harness",
} as const;

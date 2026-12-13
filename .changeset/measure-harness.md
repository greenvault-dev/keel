---
"@keel-kit/measure-harness": minor
---

First release of measure-harness: the on-device measurement assets (an XCTest host app and UI-test runner with an xcodegen spec, a hand-calibration page, and `analyze.py` for clock reading, edge tracking and spring fits) with a TypeScript entry: `HARNESS_DIR`, `CALIBRATION_PAGE_DIR`, `ANALYZE_PY`, the `HARNESS` facts, and `parseScript` and `formatScript`, which validate a harness script against the runner's full command set before any build or run. The runner has `clock start|stop` and checks the guard before every input command.

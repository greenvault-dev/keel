# @keel-kit/drive-cli

## 0.1.0

### Minor Changes

- aeb9c9a: Drive leased Android sessions with adb. Install and launch apps, verify grants, append settings, run shell commands, capture screenshots and read logcat by mark. Android and iOS adapters now share caller and lease validation.
- 7567f84: Add leased physical iOS sessions, persistent WebDriverAgent control, CoreDevice operations and signed measurement harness commands. Share command selection and caller identity, and guard long-running process groups against owner loss.
- 65e10cf: Add backend recording and snapshot checks, hash-bound approvals, passkey enrollment and login, and a supervised browser CLI. Retire password sessions on validation when the credential policy requires a passkey.
- 384e86d: Drive shared iOS Simulator sessions with direct WebKit inspection, calibrated touch input and software keyboard controls. Share artifact destination and output validation between iOS adapters.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- a407899: Identify conflicting records by author, distinguish named theme exports and show how to wait for visible content before capture.
  
  The guide explains which themes the playground uses and resets copy feedback when the displayed snippet changes.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [3995de5]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [aeb9c9a]
- Updated dependencies [5469af0]
- Updated dependencies [cda4090]
- Updated dependencies [7567f84]
- Updated dependencies [5469af0]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [384e86d]
- Updated dependencies [68a0f80]
  - @keel-kit/browser@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/drive@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/android@0.1.0
  - @keel-kit/proc@0.1.0
  - @keel-kit/ios-device@0.1.0
  - @keel-kit/measure-harness@0.1.0
  - @keel-kit/ios-sim@0.1.0

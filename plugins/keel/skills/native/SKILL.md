---
name: native
description: "Find Keel owners for native iOS and Android apps: SwiftUI and Compose libraries, theme colours for native code, and drivers that install, operate and capture an app on a simulator, emulator or phone. Use before building native UI or a phone test script."
---

# Native apps and devices

Start with [keel:use](../use/SKILL.md) and find the toolkit checkout. Paths below are relative to it. The native libraries are source packages outside npm, so `node_modules` never shows them.

## Views and theme

| Need | Owner |
|---|---|
| Chat transcript and message actions | `native/apple` (Swift package), `native/compose` (Gradle module) |
| Theme, button, row with section, confirmation | The same two libraries |
| Other views | No native library yet. Use system controls and follow the contract in `packages/ui-contracts` |
| The theme file both libraries read | `keel-studio native` in `packages/theme-studio` |

Check `native/README.md` first, because the libraries grow. Keep a local version of a missing view small and report the gap as described in [keel:extend](../extend/SKILL.md), or to the user when you cannot edit the toolkit.

Keep one theme document per product. Write the theme file from it, commit both and load the file in each app. `native/README.md` has the command, and `examples/native-comparison` shows two apps that use it.

## Devices

| Target | Owner | Limits |
|---|---|---|
| iPhone or iPad | `packages/ios-device` | Needs a Mac with Xcode and signing. No `scroll`, use `drag` |
| iPhone screenshots, when `drive shot` is refused, and motion measurements | `packages/measure-harness` | Runs without WebDriverAgent |
| iOS Simulator | `packages/ios-sim` | Needs a Mac with an iOS runtime, axe and Python 3. Install the app with the Node API or `xcrun simctl install` |
| Android phone or emulator | `packages/android` | Installs, opens and captures. `tap`, `type` and `scroll` are unsupported. `drive android shell -- input …` can send them without verification |

The `drive` command covers all four. In a checkout you may run code from, run `pnpm install --frozen-lockfile` and `pnpm --filter "@keel-kit/drive-cli..." build`, then `node packages/drive-cli/dist/bin.js --help`. Read the driver's README for setup, lease commands and actions that return `UNSUPPORTED`. Ask the phone's owner before using it.

## Check the screens

On a device or simulator, view each screen at the default and the largest accessibility text size, in light and dark. Scroll to the end at the largest size. The drivers have no command of their own for text size or appearance. Change them in the system settings and restore them afterwards. Previews and desktop rendering can miss text size, safe areas and the status bar. Report which combinations you checked.

# Passage

Three phone apps open the same offline crew conversation about an island trip. A reader can catch up on earlier plans, save a message, reply while a new message streams in and decide whether the trip belongs on the calendar. No action reaches a calendar, account or model service.

## Run a build

| App | Target | Entry point |
| --- | --- | --- |
| [SwiftUI and UIKit](apple/README.md) | iOS | Xcode |
| [Jetpack Compose](compose/README.md) | Android | Gradle |
| [React Native](react/README.md) | iOS and Android | Expo |

Keep the sibling [shared directory](shared/README.md) in place. The fixture is committed so each platform can build without running the toolkit's generator. The apps are independent of the toolkit workspace install and ship outside the package catalogue.

## What travels across platforms

The [fixture](shared/passage.json) defines a conversation with 2,000 initial messages, stable identities across pages, a chunked reply, the approval and action vocabulary, and two projections of the Paper theme. Keel supplies reference icon geometry and motion cases. Each host owns native input, list anchoring, focus, back navigation and how to expose accessible actions.

The distinction matters when planning an application. The [primitive catalogue](../../packages/ui-contracts/README.md) describes the API in JSON, but props can hold callbacks, renderer nodes and live references. A Swift or Kotlin client needs platform bindings for those values and its own way to observe interactions. React Native can reuse TypeScript logic, though the existing [chat binding](../../packages/chat-ui/src/types.ts) expects a complete React renderer. These trial apps implement a conversation directly.

## How to compare

Compare the two builds on each operating system first. Look for natural keyboard transitions, accessible alternatives to gestures, readable controls when text grows, and the same message staying under the reader's eye during history and streaming changes. A platform may use its own presentation for the same action.

Evaluate independence by building from a clean checkout, inspecting the dependencies needed to run offline and changing one interaction. Record the build configuration, runtime and hardware alongside each observation. Debug emulators, development hosts and signed device builds have different overheads. A successful build alone says nothing about gesture latency or screen-reader usability.

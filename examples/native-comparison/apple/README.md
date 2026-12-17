# Passage for iOS

A portrait conversation for the native comparison. This example runs offline and uses [KeelUI](../../../native/apple/README.md) for the self-sizing SwiftUI and UIKit transcript and row actions. Xcode copies [the shared fixture](../shared/passage.json) directly into the app. No JavaScript runtime, package installation, account or network service is required.

## Run on a simulator

Use Xcode 27.3 with the iOS 26.5 simulator runtime and XcodeGen 2.46.0. Keep the local Swift package at `native/apple` in the same checkout. There are no external packages to resolve. From this directory, set `SIMULATOR` to the identifier of an available iPhone simulator from `xcrun simctl list devices available`.

```sh
xcodegen generate
xcrun simctl bootstatus "$SIMULATOR" -b
xcodebuild -project Passage.xcodeproj -scheme Passage -configuration Release -destination "id=$SIMULATOR" -derivedDataPath DerivedData CODE_SIGNING_ALLOWED=NO build
xcrun simctl install "$SIMULATOR" DerivedData/Build/Products/Release-iphonesimulator/Passage.app
xcrun simctl launch "$SIMULATOR" org.example.passage
```

The generated project and build output are ignored. Regenerate after adding source files. To use the debugger, open the generated project and select the simulator and Passage scheme.

## Explore the conversation

- Scroll back in the conversation. Tap the speech bubble beside the composer to start a local reply. Tap Latest to return to the end. Sending a message also starts a reply if one is not already streaming.
- The top-right menu loads an earlier page at the current reading position, jumps to either end, switches themes and enables reduced motion. The numbers next to authors identify rows across history loads.
- Swipe right on a message to reply. The preview follows the original while it streams. Cancelling leaves the draft intact. Send to include a snapshot of the quote in the conversation.
- Swipe left to save or unsave a message. The bookmark in the navigation bar opens saved messages.
- To use either action without swiping, touch and hold a message in the conversation or use its accessibility actions.
- Tap the calendar request, drag the sheet between its two heights and choose an answer. The decision stays in memory. Relaunch the app to reset the conversation.

The app reads the fixture’s light and dark colors, spacing and radii. System text styles follow Dynamic Type. Native controls own keyboard handling, scroll physics, swipe actions and sheet presentation. The in-app motion setting suppresses SwiftUI transitions, while system gestures follow the device accessibility settings. Message formatting covers the fixture’s inline Markdown and fenced code. There is no calendar access or persistent storage.

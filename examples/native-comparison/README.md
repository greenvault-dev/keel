# Passage

Three phone apps open the same offline crew conversation about an island trip. A reader can catch up on earlier plans, save a message, reply while a new message streams in and decide whether the trip belongs on the calendar. No action reaches a calendar, account or model service.

Passage is the human group chat in the [message layout guide](../../packages/chat-ui/README.md#choose-the-message-layout). The synthetic stream simulates a crew member typing. Its arrival pattern does not turn the message into an AI response.

## Run a build

| App | Target | Entry point |
| --- | --- | --- |
| [SwiftUI and UIKit](apple/README.md) | iOS | Xcode |
| [Jetpack Compose](compose/README.md) | Android | Gradle |
| [React Native](react/README.md) | iOS and Android | Expo |

Keep the sibling [shared directory](shared/README.md) in place. The fixture is committed so each platform can build without running the toolkit's generator. The apps build independently of the pnpm workspace. The iOS and Android examples now consume [Keel’s native libraries](../../native/README.md) by relative path. Keep the repository layout intact.

## What travels across platforms

The [fixture](shared/passage.json) defines a conversation with 2,000 initial messages, stable identities across pages, a chunked reply, the approval and action vocabulary, and two projections of the Paper theme. Keel supplies reference icon geometry and motion cases. Each host owns native input, list anchoring, focus, back navigation and how to expose accessible actions.

The distinction matters when planning an application. The [primitive catalogue](../../packages/ui-contracts/README.md) describes the API in JSON, but props can hold callbacks, renderer nodes and live references. A Swift or Kotlin client needs platform bindings for those values and its own way to observe interactions. React Native can reuse TypeScript logic, though the existing [chat binding](../../packages/chat-ui/src/types.ts) expects a complete React renderer. Passage owns the example conversation, composer and navigation. The Swift and Compose libraries own transcript layout and row actions.

## How to compare

Compare the two builds on each operating system first. Look for natural keyboard transitions, accessible alternatives to gestures, readable controls when text grows, and the same message staying under the reader's eye during history and streaming changes. A platform may use its own presentation for the same action.

Evaluate independence by building from a clean checkout, inspecting the dependencies needed to run offline and changing one interaction. Record the build configuration, runtime and hardware alongside each observation. Debug emulators, development hosts and signed device builds have different overheads. A successful build alone says nothing about gesture latency or screen-reader usability.

## Renderer decision

Keel uses SwiftUI and UIKit on iOS and Jetpack Compose on Android. Each platform can evolve its controls and ship independently. The libraries share behavioral expectations and the examples share versioned data and theme projections. This choice means maintaining two implementations and testing both. The measurements below describe the original trial builds, before extracting the native libraries.

React Native remains a useful option when sharing application code matters more. One implementation delivered the change on both platforms. It used the native stack for sheets and navigation and a keyboard controller for input. Its standalone builds add a JavaScript engine, native modules, a compatible framework release and two native toolchains. The iOS trial has no external runtime dependencies. The Compose trial has a locked Android dependency graph. Both use local source dependencies and the committed fixture.

### What changed after the first build

All three apps added quoted replies after the initial conversation worked. Selecting and cancelling a quote keeps the draft. Prepending history and streaming a new row must preserve the identity of the selected message.

| Implementation | Initial source lines | Follow-up change | Lesson from the trial |
| --- | ---: | ---: | --- |
| SwiftUI with UIKit | 673 | +149 / −33 | Swipe and context menus suit the platform. Self-sizing rows needed explicit viewport anchoring after layout. |
| Jetpack Compose | 553 | +69 / −14 | A reverse lazy list with stable keys kept the reader in place. Stable keys also preserved the target of a quoted reply. |
| React Native | 810 | +182 / −60 | FlashList reused rows. A hardware Enter could send twice, so the composer now consumes a draft once. |

These counts cover the first quoted-reply change and its fixes, before the gesture revision below. They count Swift, Kotlin and TypeScript application sources. Generated code, resources and dependencies are excluded.

The change also exposed an ambiguity in the shared behavior. On iOS and Android the platform implementations freeze a quoted excerpt at send time. React Native keeps resolving the quoted ID, so a partially streamed excerpt can keep changing after send. A production contract should specify when to capture it and what to show if the source disappears.

### Moving actions off the message row

The second revision removes the permanent reply arrow. Swipe right to quote a message or left to toggle its bookmark. Touch and hold a message for both actions without a swipe. Each app also exposes named accessibility actions. A short drag should leave the draft and bookmark unchanged, and a vertical drag should scroll the conversation.

The presentation is platform-specific. On iOS the native table already offered swipe actions and a context menu. Compose exposes the actions on tap as well as long press. React Native retains tap-to-save, with an action sheet on iOS and a dialog on Android for a long press. Test discoverability as well as the space gained by removing the arrows.

### Runtime observations

On the iOS 26.5 simulator, loading 100 earlier messages held row 1988 at the same measured position. An independent review found a long-press save could shift the latest question by 87 points. After the fix the measured shift was below 0.001 point. Another review caught the quote preview joining a filename to the next line. Both the sent and draft excerpts now separate those blocks. On the Android API 36 emulator, the Compose build retained the reading position through streaming and a history load. An independent reviewer saved and quoted the itinerary, approved the trip and kept reading older messages during streaming in the standalone React Native Android build. Closing the keyboard while the reply grew could hide part of the newest quote. After separating reader gestures from layout changes, a development build showed the entire message again and retained the reading position during a history load.

Screen captures and accessibility trees show which controls and actions were exposed. They do not establish VoiceOver or TalkBack usability, one-handed comfort, sustained frame pacing or battery life. Test those on hardware before treating any trial as a production renderer.

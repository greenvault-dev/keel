# Passage for Android

A Jetpack Compose example of a crew conversation using the [local Keel UI module](../../../native/compose/README.md). The app runs offline. Gradle packages the sibling `../shared/passage.json` as a generated asset. That one fixture supplies the transcript, reply, decisions, action copy and Paper phone tokens. No calendar or messaging service is connected.

## Run on a portrait emulator

Use JDK 21, Gradle 9.4.1 on PATH, Android SDK Platform 36 and Build Tools 36.0.0. Set `ANDROID_HOME` to the SDK and `ANDROID_SERIAL` to the target emulator. Run from this directory.

```sh
gradle assembleDebug lintDebug
adb -s "${ANDROID_SERIAL:?Select an emulator}" install -r build/outputs/apk/debug/passage-debug.apk
adb -s "$ANDROID_SERIAL" shell am start -W -n example.passage/.MainActivity
```

For local measurements, run `gradle assembleBenchmark` and install `build/outputs/apk/benchmark/passage-benchmark.apk` in place of the debug APK. This variant inherits the release configuration with code and resource shrinking enabled. It uses the SDK's local debug signing key and the same app ID as the debug build.

The first build needs network access to the dependency repositories. The Gradle plugin pins are in the build script. The debug and benchmark graphs are in `gradle.lockfile`. Refresh them with `gradle assembleBenchmark assembleDebug --write-locks` when changing dependencies.

## Use the conversation

Scroll up and choose **Stream reply**. **Latest** returns to the bottom. **Conversation options** offers older history, theme and motion controls. **Review** opens a draggable approval sheet. Send a draft with the keyboard or the arrow button.

Swipe right on a message to reply or left to save it. Swipe left again to remove the bookmark. Tap or long-press a bubble to open the message menu. An outline marks the bubble while the menu is open. The accessible menu label includes the sender and the start of the message. Both actions are also available through accessibility services.

The quote above the composer follows the selected message while it streams. Choosing another message or **Cancel reply** keeps the draft intact. Sending captures the quote as it appeared at send time and clears the selection.

`Conversation.kt` supplies stable integer IDs in chronological order to `Transcript`. History rows are read on demand. `MessageRow.kt` binds the app's callbacks and bubble styling to `TranscriptRowActions`. A reply updates one row even if a draft is sent during streaming. Bold text, inline code and fenced code cover the fixture's Markdown subset. The app keeps changes in memory for the session. A fresh process starts with the original fixture.

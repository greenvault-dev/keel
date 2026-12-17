# Passage for Android

A standalone Jetpack Compose trial of a crew conversation. The app runs offline. Gradle packages the sibling `../shared/passage.json` as a generated asset. That one fixture supplies the transcript, reply, decisions, action copy and Paper phone tokens. No calendar or messaging service is connected.

## Run on a portrait emulator

Use JDK 21, Gradle 9.4.1 on PATH, Android SDK Platform 36 and Build Tools 36.0.0. Set `ANDROID_HOME` to the SDK and `ANDROID_SERIAL` to the target emulator. Run from this directory.

```sh
gradle assembleDebug lintDebug
adb -s "${ANDROID_SERIAL:?Select an emulator}" install -r build/outputs/apk/debug/passage-debug.apk
adb -s "$ANDROID_SERIAL" shell am start -W -n example.passage/.MainActivity
```

The first build needs network access to the dependency repositories. The Gradle plugin pins are in the build script. The debug graph is in `gradle.lockfile`. Refresh it with `gradle assembleDebug --write-locks` when changing dependencies.

## Use the conversation

Scroll up and choose **Stream reply**. **Latest** returns to the bottom. **Conversation options** offers older history, theme and motion controls. Tap a message or swipe it horizontally to save it. Repeat to remove the bookmark. **Review** opens a draggable approval sheet. Send a draft with the keyboard or the arrow button.

The transcript uses a reverse-layout lazy list with stable integer keys. History rows are read on demand. A reply updates one row even if a draft is sent during streaming. Bold text, inline code and fenced code cover the fixture's Markdown subset. The app keeps changes in memory for the session. A fresh process starts with the original fixture.

# Passage on React Native

This standalone Expo experiment reads [the common conversation](../shared/passage.json) directly through Metro. It keeps all changes in memory. There is no network service or device calendar integration.

Use the repository's Node version and npm from this directory. The example has its own lockfile outside the pnpm workspace.

```sh
npm ci --ignore-scripts
npm run typecheck
npm start
```

Open the local project in Expo Go for SDK 56 on an iOS simulator or Android emulator. On Android, forward the selected Metro port with `adb reverse` for that emulator. The start script selects IPv4 loopback so the manifest and bundle use the same address. If the iOS host loses native modules during fast refresh, use its full Reload action.

## Explore the conversation

- Scroll back, start **Stream reply** and load earlier messages. The numbers identify messages even when the words repeat. **Latest** returns to the end.
- Swipe left or tap a message to toggle its bookmark. Settings contains saved messages and the appearance and motion switches.
- Swipe right on a message to reply. You can also press and hold a message in the conversation or use its accessibility actions to reply or change its bookmark. Cancel the quote to keep your draft, or send them together. Tap a sent quote in the conversation to return to the original message.
- Open the calendar button and drag the sheet between its two heights. Approve or decline the local proposal. Restart the app to reset it.

## Standalone builds

Generate native projects in a fresh copy retaining the adjacent shared folder. Pin the template explicitly because the offline fallback bundled in this SDK can select a different generation.

```sh
template_dir=$(mktemp -d)
npm pack expo-template-bare-minimum@56.0.38 --pack-destination "$template_dir"
npx --no-install expo prebuild --no-install --template "$template_dir/expo-template-bare-minimum-56.0.38.tgz"
```

For Android use JDK 21, Android SDK 36, Build Tools 35.0.0 and 36.0.0, and NDK 27.1.12297006. The scoped Gradle init script selects a Gradle 9 compatible resolver when the native plugin requests version 0.5.0. This builds an arm64 Release APK using the generated development key for local testing only.

```sh
cd android
NODE_ENV=production ./gradlew :app:assembleRelease -I ../toolchain.gradle --no-parallel --max-workers=2 -Pandroid.builder.sdkDownload=false -PreactNativeArchitectures=arm64-v8a
```

For iOS, run `pod install` in the generated `ios` folder. Build the Passage scheme from the generated workspace in Release configuration. Select a simulator destination for unsigned testing or supply a matching local development signing configuration for a device build.

## Trial limits

SDK 56 matches the simulator host used for the trial. It pins React Native 0.85.3, Gesture Handler 2.31.1 and Reanimated 4.3.1. The native stack owns navigation, back handling and sheet detents. Text entry, switches and platform symbols use native controls and assets. FlashList recycles transcript cells. Message content and actions use React Native views, with a small formatter for the fixture's bold, inline code and fenced code syntax.

The SDK's build tools depend on glob 13, minimatch 10 and Zod 3. The audit found advisories in all three families. A compatible lockfile update left the findings unchanged. Fixed versions require new major versions outside the toolchain's declared ranges. Use trusted local input and reassess these dependencies before reuse.

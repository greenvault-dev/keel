# Native UI

For iOS, add [KeelUI](apple/README.md) as a local Swift package. For Android, include the [Compose library](compose/README.md) as a Gradle module. Pin the toolkit checkout to a commit in the consuming build. The two libraries can be built and upgraded independently. Each uses its platform’s scrolling, gestures and accessibility APIs.

Both libraries implement the transcript viewport with message actions, and a theme with a few basic controls.

## Transcript

Apps choose the row content and presentation. A human conversation can show named bubbles while an assistant response fills the available width. The same viewport works for both. See the [message layout guide](../packages/chat-ui/README.md#choose-the-message-layout).

## Connect an app

1. Supply messages in chronological order. Give every message a unique, stable key. Keep it through edits, streaming and history loads. Use a separate viewport state for each conversation.
2. Give the transcript a bounded height. Let the host handle keyboard insets, draft state, focus, routing and the control for returning to the latest message.
3. Render the content using the host’s theme. Supply localized action names and callbacks. Resolve actions by message identity. Keep the corresponding outcome, such as a saved flag or a reply target, in the app.
4. Use the platform’s position request to reveal a loaded message. An unknown key leaves the viewport alone. The host decides whether to fetch missing history.

| Interaction | iOS | Android |
| --- | --- | --- |
| Identify a row | Swift `Identifiable` | Stable, Bundle-saveable key |
| Read earlier messages | Observe `onReadingBackChange` | Observe `TranscriptState.atEnd` |
| Return to latest | Set the jump binding to the last ID | Call `requestLatest()` |
| Reveal a loaded item | Set the jump binding to its ID | Call `requestItem(id)` |
| Expose actions | Supply the actions to `Transcript` | Wrap the row in `TranscriptRowActions` and attach the target modifier |

A chronological array, projected theme values and observable outcomes can cross the platform boundary. Each library binds its own views, scroll state, gestures and callbacks. Neither requires a JavaScript runtime. An app using [chat-state](../packages/chat-state/README.md) can retain its existing event model and pass stable row keys through an adapter.

## Theme and controls

Both platforms read one file with the light and dark values of a [Keel theme](../packages/theme/README.md). Create a theme document from a colour, or start from a preset with `keel-studio new`. Then write the file, commit both and write it again after a change.

```sh
keel-studio generate coast --seed '#2e7d8c' --out themes/coast.json
keel-studio native themes/coast.json --out app/theme.json
```

Without the npm packages, run the same commands in a toolkit checkout as `pnpm exec node --conditions=keel-source packages/theme-studio/src/cli.ts …`. Wrap the app in the theme once. The controls read it from there. The theme paints no background, so give each screen `colors.bg`.

| Contract | iOS | Android |
| --- | --- | --- |
| Theme | `keelTheme(_:)`, `keelTokens` | `KeelTheme { }`, `keelTokens` |
| `button` | `KeelButton` | `KeelButton` |
| `section`, `row` | `KeelSection`, `KeelRow`, `KeelRowDivider` | the same names |
| `sheet`, kind `confirm` | `keelConfirm(…)`, the system alert | `KeelConfirm`, the Material dialog |

The controls cover part of each [contract](../packages/ui-contracts/README.md). Use `Transcript` for conversations and system lists for long ones.

| Control | Options |
| --- | --- |
| Button | Variant primary, secondary (the default), quiet or danger. `busy` shows progress and blocks the tap. `fillsWidth: false` fits the label. |
| Section | `fill` replaces the card colour over artwork. |
| Row | `lead`, `trail`, `danger` and an action. An action row without a trail shows an arrow, except a danger row. |
| Confirmation | `destructive` is on by default and colours the confirming button. On Android, put it inside the content of the sheet that asks, so it stays above it when the screen is rebuilt. |

Disable a button or row with `.disabled(true)` on iOS and `enabled = false` on Android.

Tokens have the same names on both platforms.

| Group | Names |
| --- | --- |
| `colors` | `bg`, `raised`, `elevated`, `inset`, `fg`, `muted`, `subtle`, `line`, `lineStrong`, `accent`, `accentFill`, `accentInk`, `accentSoft`, `focus`, `selection` |
| `status` | `neutral`, `success`, `warning`, `danger`, `info`, each with `fg`, `fill`, `ink` and `soft` |
| `radius` | `inline`, `control`, `field`, `row`, `card`, `surface`, `pill` |
| `size` | `controlSm`, `controlMd`, `controlLg`, `row` |
| `gap(step)` | Steps 0 to 6, 8, 10, 12 and 16. Any other step stops the app. |

Put `ink` on `fill`, and `fg` on `soft`. Android also has `colors.scrim`. iOS sheets and alerts draw their own.

- The whole button or row takes the tap. It is at least 44 points high on iOS and 48 dp on Android.
- Heights grow with the text size. A row moves its trail below the title when both no longer fit on one line.
- Use `colors.muted` for supporting text. The theme checks its contrast. `colors.subtle` is for decoration.
- The app supplies localized words, including the one for Cancel.

## Verify the integration

[Passage](../examples/native-comparison/README.md) consumes both source libraries. Start either app with the [shared conversation](../examples/native-comparison/shared/README.md). Check that new content follows at the end, reading earlier messages survives prepends and streaming, and each accessible action targets the same message as its gesture. Keep keyboard, frame pacing and screen reader evidence separate by platform and hardware. The comparison builds in the original report predate this extraction.

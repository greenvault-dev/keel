# Native transcripts

For iOS, add [KeelUI](apple/README.md) as a local Swift package. For Android, include the [Compose library](compose/README.md) as a Gradle module. Pin the toolkit checkout to a commit in the consuming build. The two libraries can be built and upgraded independently. Each uses its platform’s scrolling, gestures and accessibility APIs.

Both libraries implement the transcript viewport and message actions. Apps choose the row content and presentation. A human conversation can show named bubbles while an assistant response fills the available width. The same viewport works for both. See the [message layout guide](../packages/chat-ui/README.md#choose-the-message-layout).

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

## Verify the integration

[Passage](../examples/native-comparison/README.md) consumes both source libraries. Start either app with the [shared conversation](../examples/native-comparison/shared/README.md). Check that new content follows at the end, reading earlier messages survives prepends and streaming, and each accessible action targets the same message as its gesture. Keep keyboard, frame pacing and screen reader evidence separate by platform and hardware. The comparison builds in the original report predate this extraction.

# KeelUI

An iOS 16+ Swift package with a scrolling conversation, a theme and basic controls. Add this directory as a local package in Xcode and link the KeelUI product. It requires Swift 6 and uses only SwiftUI and UIKit.

```swift
import KeelUI
import SwiftUI

struct Entry: Identifiable {
    let id: String
    let text: String
}

struct Timeline: View {
    let entries: [Entry]
    let reply: (String) -> Void
    @State private var jump: String?
    @State private var readingBack = false

    var body: some View {
        Transcript(entries, jump: $jump, onReadingBackChange: { readingBack = $0 },
                   actions: { entry in
            [TranscriptAction(id: "reply", label: "Reply", edge: .leading,
                              systemImage: "arrowshape.turn.up.left") { reply(entry.id) }]
        }) { entry in
            Text(entry.text).padding().accessibilityElement(children: .combine)
        }
        .overlay(alignment: .bottom) {
            if readingBack { Button("Latest") { jump = entries.last?.id } }
        }
    }
}
```

Pass a bounded height and an array in reading order with unique, stable IDs. Send a new snapshot for content or action changes. Use the same ID while a row grows. Capture any additional observable state used to draw rows in the parent view’s body.

The viewport follows the last row, including when the keyboard resizes it. Scrolling back anchors a visible row across inserts, edits and reordering. If the anchor disappears, a surviving visible neighbour takes its place. An empty list resumes following. Set the optional jump binding to an ID to reveal that row, or to the last ID to resume following. The view clears each request, including missing targets.

Supply localized labels and a distinct action ID per operation on a row. The same action appears in the native swipe, context menu and named accessibility actions. Committing in the transcript looks up the current row and operation by ID. Removed actions do nothing. Use distinct IDs for inverse operations. The app supplies row content, accessibility grouping and outcomes. Use `.transcriptActions(actions)` on a SwiftUI List row to reuse the same controls.

## Theme and controls

Add the [theme file](../README.md#theme-and-controls) to the app's resources and apply it at the root. It follows the colour scheme and tints system controls. A Keel control outside a theme stops with a message.

```swift
@main
struct Sample: App {
    private let theme = try! KeelTheme.load("theme")
    var body: some Scene { WindowGroup { Settings().keelTheme(theme) } }
}

struct Settings: View {
    @State private var removing = false
    @State private var saving = false
    @Environment(\.keelTokens) private var tokens

    var body: some View {
        VStack {
            KeelSection {
                KeelRow("Sync", action: { /* open */ }, trail: { Text("Every hour") })
                KeelRowDivider()
                KeelRow("Remove device", danger: true, action: { removing = true })
            }
            KeelButton("Save", variant: .primary, busy: saving) { saving = true }
        }
        .padding(tokens.gap(5))
        .frame(maxHeight: .infinity, alignment: .top)
        .background(tokens.colors.bg)
        .keelConfirm("Remove this device?", isPresented: $removing, message: "It stops syncing.",
                     confirm: "Remove", cancel: "Cancel") { /* remove */ }
    }
}
```

Text uses the system styles, which follow Dynamic Type.

## Tests

Open the package in Xcode and run its tests on an iOS simulator, or on a Mac with `xcodebuild test -scheme KeelUI -destination 'platform=macOS,variant=Mac Catalyst'`. The theme test reads a fixture from this checkout. See the [app integration](../../examples/native-comparison/apple/README.md) for a complete consumer.

import SwiftUI

/// A host-defined action with a stable key unique within its row.
public struct TranscriptAction: Identifiable {
    public let id: String
    let label: String
    let edge: HorizontalEdge
    let systemImage: String
    let swipeImage: String
    let tint: Color?
    var perform: @MainActor () -> Void

    public init(id: String, label: String, edge: HorizontalEdge = .trailing,
                systemImage: String, swipeImage: String? = nil, tint: Color? = nil,
                perform: @escaping @MainActor () -> Void) {
        self.id = id
        self.label = label
        self.edge = edge
        self.systemImage = systemImage
        self.swipeImage = swipeImage ?? systemImage
        self.tint = tint
        self.perform = perform
    }
}

extension View {
    /// Apply the transcript's action presentation to a SwiftUI List row.
    public func transcriptActions(_ actions: [TranscriptAction]) -> some View {
        transcriptMenu(actions)
            .swipeActions(edge: .leading) { buttons(actions, edge: .leading) }
            .swipeActions(edge: .trailing) { buttons(actions, edge: .trailing) }
    }

    @ViewBuilder
    func transcriptMenu(_ actions: [TranscriptAction]) -> some View {
        if actions.isEmpty {
            self
        } else {
            // SwiftUI already exposes context menu buttons as named accessibility actions.
            contentShape(Rectangle())
                .contextMenu { buttons(actions) }
        }
    }

    private func buttons(_ actions: [TranscriptAction], edge: HorizontalEdge? = nil) -> some View {
        ForEach(actions.filter { edge == nil || edge == $0.edge }) { action in
            Button(action: action.perform) {
                Label(action.label, systemImage: edge == nil ? action.systemImage : action.swipeImage)
            }
            .tint(edge == nil ? nil : action.tint)
        }
    }
}

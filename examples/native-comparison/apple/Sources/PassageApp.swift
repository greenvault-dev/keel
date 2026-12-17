import SwiftUI

@main
struct PassageApp: App {
    @State private var chat = try? Conversation(Passage.load())

    var body: some Scene {
        WindowGroup {
            if let chat {
                CrewView(chat: chat)
            } else {
                ContentUnavailableView("Couldn’t open Passage", systemImage: "doc.badge.ellipsis",
                    description: Text("Check the bundled passage.json and rebuild the app."))
            }
        }
    }
}

private struct CrewView: View {
    let chat: Conversation
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @State private var dark: Bool?
    @State private var lessMotion = false
    @State private var reviewing = false
    @State private var showingSaved = false
    @AccessibilityFocusState private var reviewFocus: Bool

    private var isDark: Bool { dark ?? (scheme == .dark) }
    private var paper: Paper { isDark ? chat.passage.themes.dark : chat.passage.themes.light }
    private var actions: Passage.Actions { chat.passage.actions }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                reviewButton
                Transcript(chat: chat, paper: paper)
                    .overlay(alignment: .bottom) {
                        if chat.readingBack {
                            Button {
                                chat.jump = chat.nextID - 1
                            } label: {
                                Label(chat.streaming == nil ? "Latest" : "New reply", systemImage: "arrow.down")
                            }
                            .buttonStyle(.glass)
                            .padding(.bottom, paper.gap(2))
                        }
                    }
                Composer(chat: chat, paper: paper)
            }
            .background(paper.colors.bg)
            .navigationTitle(chat.passage.title)
            .navigationSubtitle("Crew · \(chat.messages.count) messages")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Saved messages", systemImage: chat.saved.isEmpty ? "bookmark" : "bookmark.fill") {
                        showingSaved = true
                    }
                    .accessibilityValue("\(chat.saved.count)")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("Conversation options", systemImage: "ellipsis") {
                        Button(actions.older.label, systemImage: "clock.arrow.circlepath") {
                            chat.older()
                            AccessibilityNotification.Announcement(actions.older.outcome).post()
                        }
                        Button("Go to oldest", systemImage: "arrow.up.to.line") { chat.jump = chat.firstID }
                        Button("Go to latest", systemImage: "arrow.down.to.line") { chat.jump = chat.nextID - 1 }
                        Divider()
                        Toggle("Dark mode", systemImage: "moon", isOn: Binding(get: { isDark }, set: { dark = $0 }))
                        Toggle("Reduce motion", systemImage: "figure.walk.motion",
                               isOn: $lessMotion)
                    }
                }
            }
            .navigationDestination(isPresented: $showingSaved) {
                SavedView(chat: chat, paper: paper)
            }
            .sheet(isPresented: $reviewing, onDismiss: { reviewFocus = true }) {
                ReviewSheet(chat: chat, paper: paper)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
                    .presentationBackground(paper.colors.raised)
            }
        }
        .tint(paper.colors.accent)
        .preferredColorScheme(dark.map { $0 ? .dark : .light })
        .transaction { if lessMotion || systemReduceMotion { $0.disablesAnimations = true } }
    }

    private var reviewButton: some View {
        Button {
            reviewing = true
        } label: {
            HStack(spacing: paper.gap(3)) {
                Image(systemName: chat.decision == nil ? "calendar.badge.plus" : "calendar")
                Text(chat.decision?.outcome ?? chat.passage.approval.title)
                    .font(.subheadline.weight(.semibold))
                    .multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "chevron.right").font(.caption.bold())
            }
            .padding(paper.gap(3))
            .foregroundStyle(paper.colors.accent)
            .background(paper.colors.soft, in: RoundedRectangle(cornerRadius: paper.radius.row))
        }
        .accessibilityFocused($reviewFocus)
        .accessibilityHint("Review calendar request")
        .padding(.horizontal, paper.gap(4))
        .padding(.vertical, paper.gap(2))
    }
}

private struct Composer: View {
    let chat: Conversation
    let paper: Paper
    @State private var draft = ""
    @FocusState private var typing: Bool
    private var actions: Passage.Actions { chat.passage.actions }
    private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(spacing: paper.gap(2)) {
            if let quote = chat.selectedQuote {
                HStack {
                    QuoteView(quote: quote, paper: paper)
                    Spacer(minLength: 0)
                    Button {
                        chat.replyingTo = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title2)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Cancel reply")
                }
                .padding(.leading, paper.gap(1))
            }
            controls
        }
        .onChange(of: chat.replyingTo) { _, selection in
            if selection != nil { typing = true }
        }
        .padding(.horizontal, paper.gap(3))
        .padding(.vertical, paper.gap(2))
        .background(paper.colors.raised)
        .overlay(alignment: .top) { Divider() }
        .toolbar {
            ToolbarItem(placement: .keyboard) {
                Button("Done") { typing = false }
            }
        }
    }

    private var controls: some View {
        HStack(alignment: .bottom, spacing: paper.gap(2)) {
            Button {
                chat.stream()
            } label: {
                Image(systemName: chat.streaming == nil ? "text.bubble" : "ellipsis.bubble.fill")
                    .font(.title2)
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel(actions.stream.label)
            .accessibilityValue(chat.streaming == nil ? "" : "Streaming")
            .disabled(chat.streaming != nil)

            TextField("Message crew", text: $draft, axis: .vertical)
                .lineLimit(1...4)
                .accessibilityLabel("Message crew")
                .focused($typing)
                .padding(.horizontal, paper.gap(3))
                .frame(minHeight: 44)
                .foregroundStyle(paper.colors.fg)
                .background(paper.colors.inset, in: RoundedRectangle(cornerRadius: paper.radius.field))

            Button {
                chat.send(draft)
                draft = ""
                typing = true
                AccessibilityNotification.Announcement(actions.send.outcome).post()
            } label: {
                Image(systemName: "arrow.up")
                    .font(.headline)
                    .frame(width: 44, height: 44)
                    .foregroundStyle(empty ? paper.colors.muted : paper.colors.ink)
                    .background(empty ? paper.colors.inset : paper.colors.fill, in: Circle())
            }
            .accessibilityLabel(actions.send.label)
            .disabled(empty)
        }
    }
}

private struct ReviewSheet: View {
    let chat: Conversation
    let paper: Paper
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: paper.gap(4)) {
                    Image(systemName: "calendar.badge.plus").font(.largeTitle).foregroundStyle(paper.colors.accent)
                        .accessibilityHidden(true)
                    Text(chat.passage.approval.title).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                    Text(chat.passage.approval.detail).foregroundStyle(paper.colors.muted)
                    if let decision = chat.decision {
                        Label(decision.outcome, systemImage: "checkmark.circle")
                            .font(.headline).foregroundStyle(paper.colors.accent)
                    } else {
                        choice(chat.passage.actions.approve)
                            .buttonStyle(.borderedProminent)
                            .tint(paper.colors.fill)
                            .foregroundStyle(paper.colors.ink)
                        choice(chat.passage.actions.decline).buttonStyle(.bordered)
                    }
                }
                .controlSize(.large)
                .multilineTextAlignment(.center)
                .padding(.horizontal, paper.gap(6))
            }
            .navigationTitle("Crew calendar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
    }

    private func choice(_ action: Passage.Action) -> some View {
        Button {
            chat.decision = action
            dismiss()
            AccessibilityNotification.Announcement(action.outcome).post()
        } label: { Text(action.label).frame(maxWidth: .infinity) }
    }
}

private struct SavedView: View {
    let chat: Conversation
    let paper: Paper
    var body: some View {
        List(chat.savedMessages) { message in
            let label = chat.saveAction(message.id).label
            MessageRow(message: message, saved: true, paper: paper, saveLabel: label,
                       toggle: { chat.toggleSave(message.id) })
            .listRowInsets(EdgeInsets())
            .listRowBackground(paper.colors.bg)
            .swipeActions {
                Button(label, systemImage: "bookmark.slash") { chat.toggleSave(message.id) }
            }
        }
        .listStyle(.plain)
        .background(paper.colors.bg)
        .navigationTitle("Saved messages")
        .overlay {
            if chat.saved.isEmpty {
                ContentUnavailableView("No saved messages", systemImage: "bookmark",
                    description: Text("Swipe left on a message or hold it to save it here."))
            }
        }
    }
}

import KeelUI
import SwiftUI

struct ConversationTranscript: View {
    @Bindable var chat: Conversation
    let paper: KeelTokens

    var body: some View {
        let saved = chat.saved
        Transcript(chat.messages, jump: $chat.jump, onReadingBackChange: { chat.readingBack = $0 },
                   actions: { message in
            [
                TranscriptAction(id: "reply", label: "Reply", edge: .leading,
                                 systemImage: "arrowshape.turn.up.left", swipeImage: "arrowshape.turn.up.left.fill",
                                 tint: paper.colors.accentFill) { chat.replyingTo = message.id },
                chat.bookmarkAction(message.id, tint: paper.colors.accentFill),
            ]
        }) { message in
            MessageRow(message: message, saved: saved.contains(message.id), paper: paper) { chat.jump = $0 }
        }
    }
}

extension Conversation {
    func bookmarkAction(_ id: Int, tint: Color? = nil) -> TranscriptAction {
        let bookmarked = saved.contains(id)
        return TranscriptAction(id: bookmarked ? "unsave" : "save", label: saveAction(id).label,
                                systemImage: bookmarked ? "bookmark.slash" : "bookmark",
                                swipeImage: bookmarked ? nil : "bookmark.fill", tint: tint) {
            self.toggleSave(id)
        }
    }
}

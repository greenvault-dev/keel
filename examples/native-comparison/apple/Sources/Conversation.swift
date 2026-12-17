import Foundation
import Observation

struct Passage: Decodable {
    struct Line: Decodable {
        let author, text: String
    }
    struct Reply: Decodable {
        let author: String
        let chunks: [String]
        let intervalMs: Int
    }
    struct Approval: Decodable {
        let title, detail: String
    }
    struct Action: Decodable {
        let label, outcome: String
    }
    struct Actions: Decodable {
        let save, unsave, approve, decline, send, older, stream: Action
    }
    struct Themes: Decodable {
        let light, dark: Paper
    }

    let version: Int
    let title: String
    let count, pageSize: Int
    let templates: [Line]
    let reply: Reply
    let approval: Approval
    let actions: Actions
    let themes: Themes

    static func load() throws -> Self {
        guard let url = Bundle.main.url(forResource: "passage", withExtension: "json") else {
            throw CocoaError(.fileNoSuchFile)
        }
        let fixture = try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
        guard fixture.version == 1, fixture.count > 0, fixture.pageSize > 0,
              !fixture.templates.isEmpty, !fixture.reply.chunks.isEmpty else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return fixture
    }

    func message(_ id: Int) -> Message {
        let n = templates.count
        let line = templates[((id % n) + n) % n]
        return Message(id: id, author: line.author, text: line.text)
    }
}

struct Message: Identifiable {
    struct Quote {
        let id: Int
        let author, text: String
    }

    static let me = "You"
    let id: Int
    let author: String
    var text: String
    var quote: Quote?
    var excerpt: Quote { Quote(id: id, author: author, text: text) }
    var outgoing: Bool { author == Self.me }
}

@MainActor @Observable
final class Conversation {
    let passage: Passage
    private(set) var messages: [Message]
    private(set) var saved: Set<Int> = []
    private(set) var streaming: Int?
    var decision: Passage.Action?
    var replyingTo: Int?
    var selectedQuote: Message.Quote? { replyingTo.map { message($0).excerpt } }
    var jump: Int?
    var readingBack = false

    init(_ passage: Passage) {
        self.passage = passage
        messages = (0..<passage.count).map(passage.message)
    }

    var firstID: Int { messages[0].id }
    var nextID: Int { firstID + messages.count }
    var savedMessages: [Message] { saved.sorted().map(message) }
    func message(_ id: Int) -> Message { messages[id - firstID] }

    func older() {
        let page = (firstID - passage.pageSize)..<firstID
        messages.insert(contentsOf: page.map(passage.message), at: 0)
    }

    func saveAction(_ id: Int) -> Passage.Action {
        saved.contains(id) ? passage.actions.unsave : passage.actions.save
    }

    func toggleSave(_ id: Int) {
        if saved.remove(id) == nil { saved.insert(id) }
    }

    func send(_ text: String) {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else { return }
        // Selection follows the live source. Sending freezes its text at that moment.
        messages.append(Message(id: nextID, author: Message.me, text: body, quote: selectedQuote))
        replyingTo = nil
        stream()
        jump = nextID - 1
    }

    func stream() {
        guard streaming == nil else { return }
        let reply = passage.reply
        let id = nextID
        streaming = id
        messages.append(Message(id: id, author: reply.author, text: ""))
        Task {
            defer { streaming = nil }
            for chunk in reply.chunks {
                do { try await Task.sleep(for: .milliseconds(reply.intervalMs)) }
                catch { return }
                // Prepending moves indices. The reply retains its ID even if the user sends again.
                messages[id - firstID].text.append(chunk)
            }
        }
    }
}

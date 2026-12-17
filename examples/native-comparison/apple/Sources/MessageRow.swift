import SwiftUI

struct Paper: Decodable, Equatable {
    struct Radius: Decodable, Equatable {
        let row, card, field: CGFloat
    }

    struct Colors: Decodable, Equatable {
        let bg, raised, inset, fg, muted, line, accent, fill, ink, soft: Color

        enum CodingKeys: String, CodingKey {
            case bg, fg, line, accent
            case raised = "bg-raised", inset = "bg-inset", muted = "fg-muted"
            case fill = "accent-fill", ink = "accent-ink", soft = "accent-soft"
        }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            func color(_ key: CodingKeys) throws -> Color {
                let hex = try values.decode(String.self, forKey: key)
                guard hex.count == 7, hex.first == "#", let rgb = UInt32(hex.dropFirst(), radix: 16) else {
                    throw DecodingError.dataCorruptedError(forKey: key, in: values, debugDescription: "Expected #RRGGBB")
                }
                func channel(_ shift: Int) -> Double { Double((rgb >> shift) & 255) / 255 }
                return Color(red: channel(16), green: channel(8), blue: channel(0))
            }
            bg = try color(.bg)
            raised = try color(.raised)
            inset = try color(.inset)
            fg = try color(.fg)
            muted = try color(.muted)
            line = try color(.line)
            accent = try color(.accent)
            fill = try color(.fill)
            ink = try color(.ink)
            soft = try color(.soft)
        }
    }

    let colors: Colors
    let radius: Radius
    let space: [Int: CGFloat]
    func gap(_ step: Int) -> CGFloat { space[step]! }
}

struct MessageRow: View {
    let message: Message
    let saved: Bool
    let paper: Paper
    let saveLabel: String
    let toggle: () -> Void
    var reply: (() -> Void)?
    @Environment(\.dynamicTypeSize) private var type
    private var colors: Paper.Colors { paper.colors }

    private var symbol: String {
        switch message.author {
        case "Skipper": "helm"
        case "Navigator": "location.north.fill"
        case "Cook": "fork.knife"
        default: "sailboat.fill"
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: paper.gap(3)) {
            if message.outgoing {
                Spacer(minLength: type.isAccessibilitySize ? 0 : paper.gap(10))
            } else if !type.isAccessibilitySize {
                Image(systemName: symbol)
                    .font(.subheadline)
                    .frame(width: paper.gap(8), height: paper.gap(8))
                    .foregroundStyle(colors.accent)
                    .background(colors.soft, in: Circle())
                    .accessibilityHidden(true)
            }

            VStack(alignment: .leading, spacing: paper.gap(1)) {
                HStack {
                    Text(message.author).font(.subheadline.weight(.semibold))
                    Text("#\(String(message.id))").font(.caption.monospacedDigit()).foregroundStyle(colors.muted)
                    if saved {
                        Image(systemName: "bookmark.fill")
                            .font(.caption)
                            .foregroundStyle(colors.accent)
                            .accessibilityLabel("Saved")
                    }
                    if let reply {
                        Button(action: reply) {
                            Image(systemName: "arrowshape.turn.up.left")
                                .font(.subheadline)
                                .foregroundStyle(colors.accent)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Reply")
                        .padding(.vertical, -paper.gap(3))
                    }
                }
                if let quote = message.quote {
                    QuoteView(quote: quote, paper: paper)
                }
                MessageText(source: message.text, paper: paper)
            }
            .padding(message.outgoing ? paper.gap(3) : 0)
            .background(message.outgoing ? colors.soft : .clear, in: RoundedRectangle(cornerRadius: paper.radius.card))
        }
        .frame(maxWidth: .infinity, alignment: message.outgoing ? .trailing : .leading)
        .padding(.horizontal, paper.gap(4))
        .padding(.vertical, paper.gap(2))
        .foregroundStyle(colors.fg)
        .contentShape(Rectangle())
        .contextMenu {
            if let reply {
                Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply)
            }
            Button(saveLabel, systemImage: saved ? "bookmark.slash" : "bookmark", action: toggle)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("message-\(message.id)")
        .accessibilityAction(named: Text(saveLabel), toggle)
        .accessibilityActions {
            if let reply { Button("Reply", action: reply) }
        }
    }
}

struct QuoteView: View {
    let quote: Message.Quote
    let paper: Paper

    var body: some View {
        VStack(alignment: .leading, spacing: paper.gap(1)) {
            Text("Reply to \(quote.author) #\(String(quote.id))")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(paper.colors.accent)
            Text(MessageBlock.excerpt(quote.text))
                .font(.footnote)
                .foregroundStyle(paper.colors.muted)
                .lineLimit(1)
        }
        .padding(.leading, paper.gap(2))
        .overlay(alignment: .leading) {
            Capsule().fill(paper.colors.accent).frame(width: paper.gap(1))
        }
        .accessibilityElement(children: .combine)
    }
}

private struct MessageBlock {
    let isCode: Bool
    let text: String

    static func parse(_ source: String) -> [Self] {
        source.components(separatedBy: "```").enumerated().compactMap { index, part in
            let isCode = !index.isMultiple(of: 2)
            let body = isCode ? part.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).last : part[...]
            let text = (body ?? "").trimmingCharacters(in: .newlines)
            return text.isEmpty ? nil : Self(isCode: isCode, text: text)
        }
    }

    private static func inline(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(
            interpretedSyntax: .inlineOnlyPreservingWhitespace
        ))) ?? AttributedString(text)
    }

    var content: AttributedString { isCode ? AttributedString(text) : Self.inline(text) }

    static func excerpt(_ source: String) -> AttributedString {
        // Full Markdown parsing drops the boundary between a paragraph and a fenced block.
        parse(source).reduce(into: AttributedString()) { result, block in
            if !result.characters.isEmpty { result += AttributedString(" ") }
            let line = block.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            result += block.isCode ? AttributedString(line) : inline(line)
        }
    }
}

private struct MessageText: View {
    let source: String
    let paper: Paper

    var body: some View {
        let blocks = MessageBlock.parse(source)
        if source.isEmpty {
            Text("Typing…").foregroundStyle(paper.colors.muted)
        }
        ForEach(blocks.indices, id: \.self) { i in
            let block = blocks[i]
            if block.isCode {
                Text(block.content)
                    .font(.footnote.monospaced())
                    .padding(paper.gap(3))
                    .background(paper.colors.inset, in: RoundedRectangle(cornerRadius: paper.radius.row))
            } else {
                Text(block.content)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

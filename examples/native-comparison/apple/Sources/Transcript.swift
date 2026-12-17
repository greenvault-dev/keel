import SwiftUI
import UIKit

// The table owns the viewport. Keep SwiftUI informed only when the reader leaves or returns to the tail.
struct Transcript: UIViewRepresentable {
    let chat: Conversation
    let paper: Paper

    func makeUIView(context: Context) -> MessageTable { MessageTable(chat: chat, paper: paper) }

    func updateUIView(_ table: MessageTable, context: Context) {
        table.update(first: chat.firstID, end: chat.nextID, saved: chat.saved,
                     streaming: chat.streaming, paper: paper, jump: chat.jump)
    }
}

final class MessageTable: UITableView, UITableViewDataSource, UITableViewDelegate {
    private let chat: Conversation
    private var paper: Paper
    private var first: Int
    private var end: Int
    private var saved = Set<Int>()
    private var streamID: Int?
    private var streamText: String?
    private var following = true
    private var readingAnchor: (id: Int, offset: CGFloat)?

    init(chat: Conversation, paper: Paper) {
        self.chat = chat
        self.paper = paper
        first = chat.firstID
        end = chat.nextID
        super.init(frame: .zero, style: .plain)
        dataSource = self
        delegate = self
        backgroundColor = .clear
        separatorStyle = .none
        contentInsetAdjustmentBehavior = .never
        keyboardDismissMode = .interactive
        allowsSelection = false
        register(UITableViewCell.self, forCellReuseIdentifier: "message")
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        // Opening a menu or inserting history can change UIKit’s estimates over several layouts.
        // Anchor an actual visible cell until the reader scrolls or jumps elsewhere.
        if let anchor = readingAnchor {
            let row = IndexPath(row: anchor.id - first, section: 0)
            let y = (cellForRow(at: row)?.frame.minY ?? rectForRow(at: row).minY) - anchor.offset
            if abs(y - bounds.minY) > 0.5 {
                setContentOffset(CGPoint(x: 0, y: y), animated: false)
            }
        }
        if following && !isDragging && !isDecelerating && !isTracking && abs(bounds.maxY - contentSize.height) > 0.5 {
            pinTail()
        }
    }

    private func pinTail() {
        guard bounds.height > 0 else { return }
        scrollToRow(at: IndexPath(row: end - first - 1, section: 0), at: .bottom, animated: false)
    }

    private func follow(_ value: Bool) {
        guard following != value else { return }
        following = value
        Task { @MainActor in chat.readingBack = !following }
    }

    private func rememberPosition() {
        guard !following, let row = indexPathForRow(at: CGPoint(x: bounds.midX, y: bounds.midY)),
              let cell = cellForRow(at: row) else { return }
        readingAnchor = (first + row.row, cell.frame.minY - bounds.minY)
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { rememberPosition() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { rememberPosition() }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { readingAnchor = nil }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        readingAnchor = nil
        return true
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if isTracking || isDragging || isDecelerating {
            follow(bounds.maxY >= contentSize.height - 1)
        }
    }

    func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { follow(false) }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        readingAnchor = nil
        let moved = super.accessibilityScroll(direction)
        if moved { follow(bounds.maxY >= contentSize.height - 1) }
        return moved
    }

    func update(first newFirst: Int, end newEnd: Int, saved newSaved: Set<Int>,
                streaming: Int?, paper newPaper: Paper, jump: Int?) {
        let text = streaming.map { chat.messages[$0 - newFirst].text }
        let reloadVisible = paper != newPaper || saved != newSaved
        let changedReply = streamID != streaming || text != streamText
        let reply = streaming ?? streamID
        let prepended = first - newFirst
        let appended = newEnd - end
        let oldCount = end - first
        saved = newSaved
        paper = newPaper
        streamID = streaming
        streamText = text

        UIView.performWithoutAnimation {
            if prepended > 0 && readingAnchor == nil { rememberPosition() }
            first = newFirst
            end = newEnd
            if prepended > 0 || appended > 0 {
                let tail = oldCount + prepended
                let rows = Array(0..<prepended) + Array(tail..<(tail + appended))
                insertRows(at: rows.map { IndexPath(row: $0, section: 0) }, with: .none)
            }

            let dirty = (indexPathsForVisibleRows ?? []).filter {
                reloadVisible || (changedReply && first + $0.row == reply)
            }
            if !dirty.isEmpty { reconfigureRows(at: dirty) }

            if let jump {
                readingAnchor = nil
                follow(jump >= end - 1)
                scrollToRow(at: IndexPath(row: jump - first, section: 0),
                            at: following ? .bottom : .top, animated: false)
                Task { @MainActor in
                    if chat.jump == jump { chat.jump = nil }
                }
            } else if following && (prepended > 0 || appended > 0 || changedReply || reloadVisible) {
                layoutIfNeeded()
                pinTail()
            }
        }
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { end - first }

    func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
        let cell = dequeueReusableCell(withIdentifier: "message", for: path)
        let message = chat.message(first + path.row)
        let label = chat.saveAction(message.id).label
        cell.backgroundColor = .clear
        cell.contentConfiguration = UIHostingConfiguration { [saved, paper, chat] in
            MessageRow(message: message, saved: saved.contains(message.id), paper: paper,
                       saveLabel: label, toggle: { chat.toggleSave(message.id) },
                       reply: { chat.replyingTo = message.id })
        }.margins(.all, 0)
        return cell
    }

    func tableView(_ tableView: UITableView, leadingSwipeActionsConfigurationForRowAt path: IndexPath)
        -> UISwipeActionsConfiguration? {
        let id = first + path.row
        let action = UIContextualAction(style: .normal, title: "Reply") { [chat] _, _, done in
            done(true)
            chat.replyingTo = id
        }
        action.image = UIImage(systemName: "arrowshape.turn.up.left.fill")
        action.backgroundColor = UIColor(paper.colors.fill)
        return UISwipeActionsConfiguration(actions: [action])
    }

    func tableView(_ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt path: IndexPath)
        -> UISwipeActionsConfiguration? {
        let id = first + path.row
        let action = UIContextualAction(style: .normal, title: chat.saveAction(id).label) { [chat] _, _, done in
            chat.toggleSave(id)
            done(true)
        }
        action.image = UIImage(systemName: saved.contains(id) ? "bookmark.slash" : "bookmark.fill")
        action.backgroundColor = UIColor(paper.colors.fill)
        return UISwipeActionsConfiguration(actions: [action])
    }
}

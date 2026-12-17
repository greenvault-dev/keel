import SwiftUI
import UIKit

/// A self-sizing, chronological list that follows new content until the reader scrolls back.
public struct Transcript<Item: Identifiable, Content: View>: View {
    fileprivate let items: [Item]
    fileprivate let jump: Binding<Item.ID?>
    fileprivate let onReadingBackChange: @MainActor (Bool) -> Void
    fileprivate let actions: @MainActor (Item) -> [TranscriptAction]
    fileprivate let content: @MainActor (Item) -> Content

    /// Supply unique stable IDs. A non-nil jump is consumed once, even if its row has gone.
    public init(_ items: [Item], jump: Binding<Item.ID?> = .constant(nil),
                onReadingBackChange: @escaping @MainActor (Bool) -> Void = { _ in },
                actions: @escaping @MainActor (Item) -> [TranscriptAction] = { _ in [] },
                @ViewBuilder content: @escaping @MainActor (Item) -> Content) {
        self.items = items
        self.jump = jump
        self.onReadingBackChange = onReadingBackChange
        self.actions = actions
        self.content = content
    }

    public var body: some View { TranscriptHost(model: self) }
}

private struct TranscriptHost<Item: Identifiable, Content: View>: UIViewRepresentable {
    let model: Transcript<Item, Content>

    func makeUIView(context: Context) -> TranscriptTable<Item, Content> { TranscriptTable(model) }
    func updateUIView(_ table: TranscriptTable<Item, Content>, context: Context) { table.update(model) }
}

private final class TranscriptTable<Item: Identifiable, Content: View>: UITableView, UITableViewDataSource, UITableViewDelegate {
    private var model: Transcript<Item, Content>
    private var rows: TranscriptIndex<Item.ID>
    private var following = true
    private var readingAnchor: (id: Item.ID, offset: CGFloat)?
    private var moving: Bool { isDragging || isDecelerating || isTracking }

    init(_ model: Transcript<Item, Content>) {
        self.model = model
        rows = TranscriptIndex(model.items.map(\.id))
        super.init(frame: .zero, style: .plain)
        dataSource = self
        delegate = self
        backgroundColor = .clear
        separatorStyle = .none
        contentInsetAdjustmentBehavior = .never
        keyboardDismissMode = .interactive
        allowsSelection = false
        register(UITableViewCell.self, forCellReuseIdentifier: "row")
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !moving, bounds.height > 0 else { return }
        // UIKit refines height estimates over several layouts after a menu or history load.
        if let anchor = readingAnchor, let index = rows[anchor.id] {
            let path = IndexPath(row: index, section: 0)
            let top = cellForRow(at: path)?.frame.minY ?? rectForRow(at: path).minY
            let y = max(0, min(top - anchor.offset, contentSize.height - bounds.height))
            if abs(y - bounds.minY) > 0.5 {
                setContentOffset(CGPoint(x: 0, y: y), animated: false)
            }
        } else if following && abs(bounds.minY - max(0, contentSize.height - bounds.height)) > 0.5 {
            pinTail()
        }
    }

    private func pinTail() {
        guard bounds.height > 0, let last = rows.ids.indices.last else { return }
        scrollToRow(at: IndexPath(row: last, section: 0), at: .bottom, animated: false)
    }

    private func follow(_ value: Bool) {
        guard following != value else { return }
        following = value
        if value { readingAnchor = nil }
        Task { @MainActor [weak self] in
            guard let self, self.following == value else { return }
            self.model.onReadingBackChange(!value)
        }
    }

    private func rememberPosition(surviving next: TranscriptIndex<Item.ID>? = nil) {
        guard !following else { return }
        // Prefer the cell under the centre of the viewport, or a neighbour if it was removed.
        let cells = visibleCells.filter { cell in
            guard let path = indexPath(for: cell) else { return false }
            return next == nil || next?[rows.ids[path.row]] != nil
        }
        let nearest = cells.min { abs($0.frame.midY - bounds.midY) < abs($1.frame.midY - bounds.midY) }
        guard let cell = nearest, let path = indexPath(for: cell) else { return }
        readingAnchor = (rows.ids[path.row], cell.frame.minY - bounds.minY)
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { readingAnchor = nil }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { rememberPosition() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { rememberPosition() }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        readingAnchor = nil
        follow(false)
        return true
    }

    func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { rememberPosition() }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if moving { follow(bounds.maxY >= contentSize.height - 1) }
    }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        readingAnchor = nil
        let moved = super.accessibilityScroll(direction)
        if moved { follow(bounds.maxY >= contentSize.height - 1) }
        rememberPosition()
        return moved
    }

    func update(_ next: Transcript<Item, Content>) {
        let ids = next.items.map(\.id)
        let updated = ids == rows.ids ? rows : TranscriptIndex(ids)
        let insertions = updated.insertions(since: rows)
        if let anchor = readingAnchor, updated[anchor.id] == nil { readingAnchor = nil }
        if !following && readingAnchor == nil && !moving {
            rememberPosition(surviving: updated)
            if readingAnchor == nil { follow(true) }
        }
        if ids.isEmpty { follow(true) }

        UIView.performWithoutAnimation {
            model = next
            rows = updated
            if let insertions {
                if !insertions.isEmpty {
                    insertRows(at: insertions.map { IndexPath(row: $0, section: 0) }, with: .none)
                }
                // A page and an edit to a visible row can arrive in the same update.
                if let visible = indexPathsForVisibleRows, !visible.isEmpty { reconfigureRows(at: visible) }
            } else {
                reloadData()
            }

            if let target = model.jump.wrappedValue {
                if let index = rows[target] {
                    follow(index == ids.indices.last)
                    readingAnchor = following ? nil : (target, 0)
                    scrollToRow(at: IndexPath(row: index, section: 0),
                                at: following ? .bottom : .top, animated: false)
                }
                Task { @MainActor [weak self] in
                    guard let self, self.model.jump.wrappedValue == target else { return }
                    self.model.jump.wrappedValue = nil
                }
            }
            if following && !moving {
                layoutIfNeeded()
                pinTail()
            }
        }
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.ids.count }

    func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
        let cell = dequeueReusableCell(withIdentifier: "row", for: path)
        let item = model.items[path.row]
        let content = model.content(item)
        let actions = model.actions(item).map { action in
            var bound = action
            bound.perform = { [weak self, id = item.id, key = action.id] in self?.action(id, key)?.perform() }
            return bound
        }
        cell.backgroundColor = .clear
        cell.contentConfiguration = UIHostingConfiguration {
            content.transcriptMenu(actions).id(item.id)
        }.margins(.all, 0)
        return cell
    }

    // A held menu can outlive a page, a toggle or an edit. Resolve both identities on commit.
    private func action(_ id: Item.ID, _ key: String) -> TranscriptAction? {
        guard let row = rows[id] else { return nil }
        return model.actions(model.items[row]).first { $0.id == key }
    }

    private func swipes(_ edge: HorizontalEdge, at path: IndexPath) -> UISwipeActionsConfiguration? {
        guard model.items.indices.contains(path.row) else { return nil }
        let item = model.items[path.row]
        let actions = model.actions(item).filter { $0.edge == edge }.map { spec in
            let action = UIContextualAction(style: .normal, title: spec.label) {
                [weak self, id = item.id, key = spec.id] _, _, done in
                guard let current = self?.action(id, key) else { return done(false) }
                done(true)
                current.perform()
            }
            action.image = UIImage(systemName: spec.swipeImage)
            if let tint = spec.tint { action.backgroundColor = UIColor(tint) }
            return action
        }
        return actions.isEmpty ? nil : UISwipeActionsConfiguration(actions: actions)
    }

    func tableView(_ tableView: UITableView, leadingSwipeActionsConfigurationForRowAt path: IndexPath)
        -> UISwipeActionsConfiguration? { swipes(.leading, at: path) }

    func tableView(_ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt path: IndexPath)
        -> UISwipeActionsConfiguration? { swipes(.trailing, at: path) }
}

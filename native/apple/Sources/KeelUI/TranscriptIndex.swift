/// A snapshot of row identity, independent of content changes and table estimates.
struct TranscriptIndex<ID: Hashable> {
    let ids: [ID]
    private let positions: [ID: Int]

    init(_ ids: [ID]) {
        self.ids = ids
        positions = Dictionary(uniqueKeysWithValues: zip(ids, ids.indices))
    }

    subscript(_ id: ID) -> Int? { positions[id] }

    /// Keep existing cells when pages arrive at either end. Rebuild for a replacement,
    /// deletion or reorder, where shifted offsets cannot identify the same rows.
    func insertions(since previous: Self) -> [Int]? {
        guard let first = previous.ids.first else { return Array(ids.indices) }
        guard let start = positions[first], ids[start...].starts(with: previous.ids) else { return nil }
        return Array(0..<start) + Array((start + previous.ids.count)..<ids.count)
    }
}

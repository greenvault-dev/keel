import Testing
@testable import KeelUI

@Test func simultaneousPagesRetainTheReadingRow() {
    let old = TranscriptIndex(["c", "a"])
    let next = TranscriptIndex(["d", "c", "a", "z"])
    #expect(next.insertions(since: old) == [0, 3])
    #expect(next["a"] == 2)
    #expect(next.insertions(since: next) == [])
}

@Test func reorderAndRemovalInvalidateOffsets() {
    let old = TranscriptIndex([90, -7, 42])
    let next = TranscriptIndex([42, 90])
    #expect(next.insertions(since: old) == nil)
    #expect(next[-7] == nil)
    #expect(next[42] == 0)
    #expect(TranscriptIndex([90, 42, -7]).insertions(since: old) == nil)
}

@Test func emptySnapshotsHaveNoTail() {
    let empty = TranscriptIndex<String>([])
    let loaded = TranscriptIndex(["first"])
    #expect(empty.ids.indices.last == nil)
    #expect(loaded.insertions(since: empty) == [0])
    #expect(empty.insertions(since: loaded) == nil)
}

package dev.keel.ui

import org.junit.Test

// Plain Kotlin checks for the decisions made before Compose lays out or dispatches a row.
class TranscriptTest {
    @Test fun keepsPositionsAndActionsByIdentity() {
        val index = TranscriptIndex<String>()
        val end = TranscriptPosition(0)
        val reading = TranscriptPosition(1, 13)
        val initial = listOf("latest", "selected", "older")
        val batch = List(250) { "new-$it" } + initial
        check(index.update(initial, end) == null)
        check("selected" in index && "missing" !in index)
        check(index.update(batch, reading) == TranscriptPosition(251, 13))
        check(index.update(batch + "history", TranscriptPosition(251, 13)) == null)
        check(index.update(initial, end) == end)
        check(index.update(batch, end, TranscriptJump("latest")) == TranscriptPosition(250))
        check(index.update(initial, TranscriptPosition(250), TranscriptJump()) == end)
        check(index.update(listOf("older", "latest"), reading) {
            listOf(reading, TranscriptPosition(2, -48))
        } == TranscriptPosition(0, -48))
        check(index.update(emptyList(), reading) == end)
        check(index.update(initial, end) == null)

        val invoked = mutableListOf<String>()
        val row = RowActions()
        val save = TranscriptAction("save", "Save") { invoked.add("old") }
        val updated = TranscriptAction("save", "Save") { invoked.add("current") }
        val inverse = TranscriptAction("remove", "Remove") { invoked.add("inverse") }
        row.update(listOf(save), "save", null, atRest = true)
        row.update(listOf(updated), "save", null, atRest = false)
        row.commit(Swipe.Left)
        check(invoked == listOf("current"))
        row.update(listOf(inverse), "remove", null, atRest = false)
        row.commit(Swipe.Left)
        check(!row.perform("save") && invoked == listOf("current"))
        check(row.perform("remove") && invoked == listOf("current", "inverse"))
        row.clear()
        check(!row.perform("remove"))
    }
}

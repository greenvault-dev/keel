package dev.keel.ui

internal data class TranscriptPosition(val index: Int, val offset: Int = 0)
internal data class TranscriptJump<ID : Any>(val id: ID? = null)

/** Supplies positions for the reverse list, including moves beyond its nearby key cache. */
internal class TranscriptIndex<ID : Any> {
    private var keys: List<ID> = emptyList()

    operator fun contains(id: ID) = id in keys

    /** Resolve explicit jumps against the incoming snapshot, then preserve the reading position. */
    fun update(
        next: List<ID>,
        first: TranscriptPosition,
        jump: TranscriptJump<ID>? = null,
        visible: () -> List<TranscriptPosition> = { emptyList() }
    ): TranscriptPosition? {
        val previous = keys
        keys = next
        if (jump != null) {
            if (jump.id == null) return TranscriptPosition(0)
            val requested = next.indexOf(jump.id)
            if (requested >= 0) return TranscriptPosition(requested)
        }
        if (previous.isEmpty()) return null
        if (next.isEmpty()) return TranscriptPosition(0)
        val anchor = previous.getOrNull(first.index) ?: return null
        if (next.getOrNull(first.index) == anchor) return null
        if (first.index == 0 && first.offset == 0) return first
        val moved = next.indexOf(anchor)
        if (moved >= 0) return first.copy(index = moved)

        // The reader's row disappeared. Keep the nearest surviving visible neighbour in place.
        for (row in visible()) {
            val id = previous.getOrNull(row.index) ?: continue
            val index = next.indexOf(id)
            if (index >= 0) return row.copy(index = index)
        }
        return null
    }
}

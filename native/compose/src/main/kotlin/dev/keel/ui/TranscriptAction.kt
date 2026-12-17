package dev.keel.ui

/** The same operation and localized label serve touch, menu and accessibility activation. */
class TranscriptAction(val id: String, val label: String, val perform: () -> Unit)

internal enum class Swipe { Left, Rest, Right }

internal class RowActions {
    private var current = emptyMap<String, TranscriptAction>()
    private var left: String? = null
    private var right: String? = null

    fun update(actions: List<TranscriptAction>, swipeLeft: String?, swipeRight: String?, atRest: Boolean) {
        current = actions.associateBy { it.id }
        require(actions.isNotEmpty() && actions.size == current.size) { "Provide distinct action IDs for this row" }
        // Keep the original operation through a drag, even if an inverse action replaces it.
        if (atRest) {
            left = swipeLeft
            right = swipeRight
        }
    }

    fun perform(id: String): Boolean {
        val action = current[id] ?: return false
        action.perform()
        return true
    }

    fun commit(direction: Swipe) {
        when (direction) {
            Swipe.Left -> left?.let(::perform)
            Swipe.Right -> right?.let(::perform)
            Swipe.Rest -> Unit
        }
    }

    fun clear() {
        current = emptyMap()
    }
}

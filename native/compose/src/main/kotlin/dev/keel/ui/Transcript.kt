package dev.keel.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@Stable
class TranscriptState<ID : Any> internal constructor(internal val list: LazyListState) {
    internal val index = TranscriptIndex<ID>()
    internal var jump by mutableStateOf<TranscriptJump<ID>?>(null)

    val atEnd: Boolean by derivedStateOf { !list.canScrollBackward }

    /** Follow the newest row on the next layout, including an item just sent. */
    fun requestLatest() {
        jump = TranscriptJump()
    }

    /** Jump to an ID from the last applied collection. Unknown IDs leave the viewport untouched. */
    fun requestItem(id: ID): Boolean {
        if (id !in index) return false
        jump = TranscriptJump(id)
        return true
    }
}

@Composable
fun <ID : Any> rememberTranscriptState(): TranscriptState<ID> {
    val list = rememberLazyListState()
    return remember(list) { TranscriptState(list) }
}

/**
 * A bottom-aligned transcript. Supply items oldest first and a unique, stable, Bundle-saveable key.
 * History appears above the oldest item. The host owns the input, insets and return control.
 */
@Composable
fun <T, ID : Any> Transcript(
    items: List<T>,
    key: (T) -> ID,
    modifier: Modifier = Modifier,
    state: TranscriptState<ID> = rememberTranscriptState(),
    contentPadding: PaddingValues = PaddingValues(0.dp),
    spacing: Dp = 0.dp,
    history: (@Composable () -> Unit)? = null,
    row: @Composable (T) -> Unit
) {
    val newestFirst = items.asReversed()
    val keys = newestFirst.map(key)
    val list = state.list
    val jump = state.jump
    SideEffect {
        val first = TranscriptPosition(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        val target = state.index.update(keys, first, jump) {
            list.layoutInfo.visibleItemsInfo.map { TranscriptPosition(it.index, -it.offset) }
        }
        if (target != null) list.requestScrollToItem(target.index, target.offset)
        if (jump != null && state.jump == jump) state.jump = null
    }
    LazyColumn(
        modifier = modifier,
        state = list,
        reverseLayout = true,
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(spacing, Alignment.Bottom)
    ) {
        items(keys.size, key = keys::get) { row(newestFirst[it]) }
        if (history != null) item { history() }
    }
}

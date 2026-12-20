package dev.keel.ui

import androidx.compose.animation.core.spring
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.SwipeToDismissBoxDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

/**
 * Attach the supplied modifier to the actionable surface inside [content]. A tap or hold opens
 * the menu. Swipe directions are physical. [reveal] is decorative, behind the moving [foreground].
 */
@Composable
fun TranscriptRowActions(
    menuLabel: String,
    revealWidth: Dp,
    modifier: Modifier = Modifier,
    swipeRight: TranscriptAction? = null,
    swipeLeft: TranscriptAction? = null,
    menuActions: List<TranscriptAction> = emptyList(),
    foreground: Modifier = Modifier,
    contentAlignment: Alignment = Alignment.TopStart,
    menuTitle: String? = null,
    reveal: @Composable BoxScope.() -> Unit = {},
    menuOpenModifier: Modifier = Modifier,
    content: @Composable (target: Modifier) -> Unit
) {
    val actions = listOfNotNull(swipeRight, swipeLeft) + menuActions
    val distance = with(LocalDensity.current) { revealWidth.toPx() }
    require(distance.isFinite() && distance > 0)
    val swipe = remember(distance, swipeLeft != null, swipeRight != null) {
        AnchoredDraggableState(Swipe.Rest, DraggableAnchors {
            if (swipeLeft != null) Swipe.Left at -distance
            Swipe.Rest at 0f
            if (swipeRight != null) Swipe.Right at distance
        })
    }
    val row = remember(swipe) { RowActions() }
    DisposableEffect(row) { onDispose { row.clear() } }
    SideEffect {
        row.update(actions, swipeLeft?.id, swipeRight?.id, atRest = swipe.requireOffset() == 0f)
    }
    val settle = remember { spring<Float>() }
    LaunchedEffect(swipe, swipe.settledValue) {
        if (swipe.settledValue == Swipe.Rest) return@LaunchedEffect
        row.commit(swipe.settledValue)
        swipe.animateTo(Swipe.Rest, settle)
    }

    var menu by remember { mutableStateOf(false) }
    val openMenu = { menu = true }
    Box(
        modifier.fillMaxWidth().clipToBounds().anchoredDraggable(
            state = swipe, orientation = Orientation.Horizontal, reverseDirection = false,
            enabled = (swipeRight != null || swipeLeft != null) && swipe.settledValue == Swipe.Rest,
            flingBehavior = AnchoredDraggableDefaults.flingBehavior(
                swipe, SwipeToDismissBoxDefaults.positionalThreshold, settle
            )
        )
    ) {
        Box(Modifier.matchParentSize().clearAndSetSemantics { }, content = reveal)
        Box(
            Modifier.fillMaxWidth().absoluteOffset { IntOffset(swipe.requireOffset().roundToInt(), 0) }
                .then(foreground),
            contentAlignment = contentAlignment
        ) {
            content(
                Modifier.combinedClickable(onClickLabel = menuLabel, onClick = openMenu, onLongClick = openMenu)
                    .then(if (menu) menuOpenModifier else Modifier)
                    .semantics(mergeDescendants = true) {
                        customActions = actions.map { action ->
                            CustomAccessibilityAction(action.label) { row.perform(action.id) }
                        }
                    }
            )
            DropdownMenu(
                expanded = menu,
                onDismissRequest = { menu = false },
                modifier = Modifier.semantics { paneTitle = menuLabel }
            ) {
                menuTitle?.let { title ->
                    Text(
                        title,
                        Modifier.padding(MenuDefaults.DropdownMenuItemContentPadding)
                            .padding(vertical = 8.dp).semantics { heading() },
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                for (action in actions) {
                    DropdownMenuItem(text = { Text(action.label) }, onClick = { menu = false; row.perform(action.id) })
                }
            }
        }
    }
}

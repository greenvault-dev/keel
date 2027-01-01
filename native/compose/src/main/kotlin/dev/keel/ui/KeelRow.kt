package dev.keel.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/** A card of related rows. Put a [KeelRowDivider] between them. Pass a [fill] when it lies on artwork. */
@Composable
fun KeelSection(modifier: Modifier = Modifier, fill: Color = keelTokens.colors.raised, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier, RoundedCornerShape(keelTokens.radius.card), color = fill, contentColor = keelTokens.colors.fg) {
        Column(Modifier.fillMaxWidth(), content = content)
    }
}

@Composable
fun KeelRowDivider() = HorizontalDivider(Modifier.padding(start = keelTokens.gap(4)), color = keelTokens.colors.line)

/**
 * A title with an optional lead and trail. The trail moves below the title when both no longer fit on one line.
 * With [onClick] the whole row takes the tap. Without it the row is plain content. A row with [onClick] and no
 * trail shows the arrow of a row that opens something, unless it is a [danger] row.
 */
@Composable
fun KeelRow(
    title: String,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    enabled: Boolean = true,
    danger: Boolean = false,
    lead: (@Composable () -> Unit)? = null,
    trail: (@Composable () -> Unit)? = null,
) {
    val tokens = keelTokens
    val target = if (onClick == null) Modifier.semantics(mergeDescendants = true) {}
        else Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick)
    Row(
        modifier.fillMaxWidth().then(target).heightIn(min = maxOf(tokens.size.row, 48.dp))
            .padding(horizontal = tokens.gap(4), vertical = tokens.gap(2)).alpha(if (enabled) 1f else .45f),
        horizontalArrangement = Arrangement.spacedBy(tokens.gap(3)), verticalAlignment = Alignment.CenterVertically,
    ) {
        val label = @Composable { Text(title, color = if (danger) tokens.status.danger.fg else tokens.colors.fg) }
        CompositionLocalProvider(LocalContentColor provides tokens.colors.muted) {
            lead?.invoke()
            if (trail != null) {
                FitOrStack(Modifier.weight(1f), tokens.gap(3), tokens.gap(1), label, trail)
            } else {
                Box(Modifier.weight(1f)) { label() }
                if (onClick != null && !danger) Chevron(tokens.colors.subtle)
            }
        }
    }
}

/** Measures both parts on one line first, so the switch follows the real text and never a guessed font scale. */
@Composable
private fun FitOrStack(modifier: Modifier, gap: Dp, stackGap: Dp, title: @Composable () -> Unit, trail: @Composable () -> Unit) {
    Layout(listOf({ Box { title() } }, { Box { trail() } }), modifier) { (titles, trails), constraints ->
        val space = gap.roundToPx()
        val width = constraints.maxWidth
        val trailWidth = trails[0].maxIntrinsicWidth(constraints.maxHeight)
        val beside = titles[0].maxIntrinsicWidth(constraints.maxHeight) + space + trailWidth <= width
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val end = trails[0].measure(loose)
        val start = titles[0].measure(if (beside) loose.copy(maxWidth = width - space - end.width) else loose)
        if (beside) {
            val height = maxOf(start.height, end.height, constraints.minHeight)
            layout(width, height) {
                start.placeRelative(0, (height - start.height) / 2)
                end.placeRelative(width - end.width, (height - end.height) / 2)
            }
        } else {
            val below = start.height + stackGap.roundToPx()
            layout(width, maxOf(below + end.height, constraints.minHeight)) {
                start.placeRelative(0, 0)
                end.placeRelative(0, below)
            }
        }
    }
}

@Composable
private fun Chevron(color: Color) {
    val forward = LocalLayoutDirection.current == LayoutDirection.Ltr
    Canvas(Modifier.size(7.dp, 12.dp)) {
        val (from, tip) = if (forward) 1.dp.toPx() to size.width - 1.dp.toPx() else size.width - 1.dp.toPx() to 1.dp.toPx()
        val inset = 1.dp.toPx()
        drawLine(color, Offset(from, inset), Offset(tip, center.y), 2.dp.toPx(), StrokeCap.Round)
        drawLine(color, Offset(tip, center.y), Offset(from, size.height - inset), 2.dp.toPx(), StrokeCap.Round)
    }
}

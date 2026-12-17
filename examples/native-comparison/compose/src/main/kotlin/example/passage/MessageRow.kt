package example.passage

import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntOffset
import kotlin.math.roundToInt

private enum class Swipe { Save, Rest, Reply }

@Composable
fun MessageRow(message: Message, saved: Boolean, fixture: Fixture, toggle: () -> Unit, reply: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val mine = message.author == "You"
    val saveLabel = if (saved) fixture.unsave.label else fixture.save.label
    val replyLabel = "Reply"
    var menu by remember { mutableStateOf(false) }
    val openMenu = { menu = true }
    val reveal = gap(12) * 2
    val distance = with(LocalDensity.current) { reveal.toPx() }
    val swipe = remember(distance) {
        AnchoredDraggableState(Swipe.Rest, DraggableAnchors {
            Swipe.Save at -distance
            Swipe.Rest at 0f
            Swipe.Reply at distance
        })
    }
    val settle = remember { spring<Float>() }
    LaunchedEffect(swipe, swipe.settledValue) {
        when (swipe.settledValue) {
            Swipe.Rest -> return@LaunchedEffect
            Swipe.Save -> toggle()
            Swipe.Reply -> reply()
        }
        swipe.animateTo(Swipe.Rest, settle)
    }

    Box(
        Modifier.fillMaxWidth().clipToBounds().anchoredDraggable(
            state = swipe, orientation = Orientation.Horizontal, reverseDirection = false,
            enabled = swipe.settledValue == Swipe.Rest,
            flingBehavior = AnchoredDraggableDefaults.flingBehavior(
                swipe, SwipeToDismissBoxDefaults.positionalThreshold, settle
            )
        )
    ) {
        Box(Modifier.matchParentSize().clearAndSetSemantics { }.background(colors.primaryContainer)) {
            Column(Modifier.align(AbsoluteAlignment.CenterLeft).width(reveal), horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(painterResource(R.drawable.reply), contentDescription = null, tint = colors.onPrimaryContainer)
                Text(replyLabel, color = colors.onPrimaryContainer, style = type.labelLarge)
            }
            Text(saveLabel, Modifier.align(AbsoluteAlignment.CenterRight).padding(horizontal = gap(4)),
                color = colors.onPrimaryContainer, style = type.labelLarge)
        }
        Box(
            Modifier.fillMaxWidth().absoluteOffset { IntOffset(swipe.requireOffset().roundToInt(), 0) }
                .background(colors.background).padding(horizontal = gap(4))
                .padding(start = if (mine) gap(12) else gap(0), end = if (mine) gap(0) else gap(12)),
            contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart
        ) {
            Column(
                Modifier.clip(MaterialTheme.shapes.large)
                    .background(if (mine) colors.primaryContainer else colors.surface)
                    .combinedClickable(onClickLabel = "Message actions", onClick = openMenu, onLongClick = openMenu)
                    .semantics(mergeDescendants = true) {
                        stateDescription = if (saved) "Saved" else "Not saved"
                        customActions = listOf(
                            CustomAccessibilityAction(replyLabel) { reply(); true },
                            CustomAccessibilityAction(saveLabel) { toggle(); true }
                        )
                    }
                    .padding(horizontal = gap(4), vertical = gap(3)),
                verticalArrangement = Arrangement.spacedBy(gap(1))
            ) {
                Text(if (saved) "${message.author}   ·   Saved" else message.author,
                    color = colors.primary, style = type.labelLarge)
                message.quote?.let { QuotePreview(it) }
                MessageBody(message.text)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text(replyLabel) }, onClick = { menu = false; reply() })
                DropdownMenuItem(text = { Text(saveLabel) }, onClick = { menu = false; toggle() })
            }
        }
    }
}

@Composable
fun QuotePreview(quote: Quote, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val preview = remember(quote, colors) {
        inlineText(quote.text.substringBefore("```").trim().ifEmpty { quote.text }, colors.surfaceVariant)
    }
    Row(modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(gap(2))) {
        Spacer(Modifier.width(gap(1)).fillMaxHeight().background(colors.primary, MaterialTheme.shapes.extraSmall))
        Column {
            Text("Reply to ${quote.author}", color = colors.primary, style = type.labelLarge)
            Text(preview, color = colors.onSurfaceVariant, style = type.bodySmall,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

// Only the three constructs in the portable fixture are interpreted.
private val inline = Regex("""\*\*(.+?)\*\*|`([^`]+)`""")

@Composable
private fun MessageBody(source: String) {
    val colors = MaterialTheme.colorScheme
    val parts = remember(source) { source.split("```") }
    for ((index, part) in parts.withIndex()) {
        if (part.isBlank()) continue
        if (index % 2 == 1) {
            val scroll = rememberScrollState()
            Text(part.substringAfter('\n').trimEnd(),
                Modifier.background(colors.surfaceVariant, MaterialTheme.shapes.small)
                    .horizontalScroll(scroll, enabled = scroll.maxValue > 0).padding(gap(3)),
                color = colors.onSurface, style = MaterialTheme.typography.labelLarge, fontFamily = FontFamily.Monospace)
        } else {
            val text = remember(part, colors) { inlineText(part.trim(), colors.surfaceVariant) }
            Text(text, color = colors.onSurface, style = MaterialTheme.typography.bodyLarge)
        }
    }
}

private fun inlineText(text: String, inset: Color) = buildAnnotatedString {
    var offset = 0
    for (match in inline.findAll(text)) {
        append(text.substring(offset, match.range.first))
        val bold = match.groups[1]
        if (bold != null) {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(bold.value) }
        } else {
            withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = inset)) { append(match.groupValues[2]) }
        }
        offset = match.range.last + 1
    }
    append(text.substring(offset))
}

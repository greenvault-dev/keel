package example.passage

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import dev.keel.ui.TranscriptAction
import dev.keel.ui.TranscriptRowActions

@Composable
fun MessageRow(
    message: Message, saved: Boolean, fixture: Fixture,
    toggle: () -> Unit, showOriginal: (Int) -> Unit, reply: () -> Unit
) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val mine = message.author == "You"
    val save = if (saved) TranscriptAction("unsave", fixture.unsave.label, toggle)
        else TranscriptAction("save", fixture.save.label, toggle)
    val respond = TranscriptAction("reply", "Reply", reply)
    val original = message.quote?.let { quote ->
        TranscriptAction("original", "Show original message") { showOriginal(quote.id) }
    }
    val width = gap(12) * 2
    val excerpt = remember(message.text) {
        inlineText(message.text.substringBefore('\n'), Color.Transparent).text.take(40)
            .dropLastWhile { it.isHighSurrogate() }
    }

    TranscriptRowActions(
        menuLabel = "Message actions for ${message.author}" + if (excerpt.isBlank()) "" else ", $excerpt",
        menuOpenModifier = Modifier.border(DividerDefaults.Thickness, colors.primary, MaterialTheme.shapes.large),
        revealWidth = width,
        swipeRight = respond,
        swipeLeft = save,
        menuActions = listOfNotNull(original),
        foreground = Modifier.background(colors.background).padding(horizontal = gap(4))
            .padding(start = if (mine) gap(12) else gap(0), end = if (mine) gap(0) else gap(12)),
        contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart,
        reveal = {
            Box(Modifier.fillMaxSize().background(colors.primaryContainer)) {
                Column(Modifier.align(AbsoluteAlignment.CenterLeft).width(width), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(painterResource(R.drawable.reply), contentDescription = null, tint = colors.onPrimaryContainer)
                    Text(respond.label, color = colors.onPrimaryContainer, style = type.labelLarge)
                }
                Text(save.label, Modifier.align(AbsoluteAlignment.CenterRight).padding(horizontal = gap(4)),
                    color = colors.onPrimaryContainer, style = type.labelLarge)
            }
        }
    ) { target ->
        Column(
            Modifier.clip(MaterialTheme.shapes.large)
                .background(if (mine) colors.primaryContainer else colors.surface)
                .then(target)
                .semantics { stateDescription = if (saved) "Saved" else "Not saved" }
                .padding(horizontal = gap(4), vertical = gap(3)),
            verticalArrangement = Arrangement.spacedBy(gap(1))
        ) {
            Text(if (saved) "${message.author}   ·   Saved" else message.author,
                color = colors.primary, style = type.labelLarge)
            if (message.quote != null && original != null) {
                // Touch has a shortcut. Keep one accessibility stop with all actions on the bubble.
                val reveal by rememberUpdatedState(original.perform)
                QuotePreview(message.quote, Modifier.pointerInput(message.quote.id) {
                    detectTapGestures(onTap = { reveal() })
                }.minimumInteractiveComponentSize())
            }
            MessageBody(message.text)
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

package example.passage

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import kotlinx.coroutines.launch

@Composable
fun MessageRow(message: Message, saved: Boolean, fixture: Fixture, toggle: () -> Unit, reply: () -> Unit) {
    val swipe = rememberSwipeToDismissBoxState()
    val scope = rememberCoroutineScope()
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val mine = message.author == "You"
    val action = if (saved) fixture.unsave else fixture.save
    val onSwipe = remember(message.id) {
        { _: SwipeToDismissBoxValue ->
            toggle()
            scope.launch { swipe.reset() }
            Unit
        }
    }

    SwipeToDismissBox(
        state = swipe, onDismiss = onSwipe,
        backgroundContent = {
            Box(Modifier.fillMaxSize().clearAndSetSemantics { }.background(colors.primaryContainer).padding(horizontal = gap(6)),
                contentAlignment = if (swipe.dismissDirection == SwipeToDismissBoxValue.EndToStart) Alignment.CenterEnd else Alignment.CenterStart) {
                Text(action.label, color = colors.onPrimaryContainer, style = type.titleMedium)
            }
        }
    ) {
        Row(Modifier.fillMaxWidth().background(colors.background).padding(horizontal = gap(4)),
            horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
            verticalAlignment = Alignment.CenterVertically) {
            if (mine) ReplyButton(message.author, reply)
            Column(
                Modifier.weight(1f, fill = false)
                    .clip(MaterialTheme.shapes.large)
                    .background(if (mine) colors.primaryContainer else colors.surface)
                    .clickable(onClickLabel = action.label, onClick = toggle)
                    .semantics(mergeDescendants = true) {
                        stateDescription = if (saved) "Saved" else "Not saved"
                        customActions = listOf(CustomAccessibilityAction("Reply") { reply(); true })
                    }
                    .padding(horizontal = gap(4), vertical = gap(3)),
                verticalArrangement = Arrangement.spacedBy(gap(1))
            ) {
                Text(if (saved) "${message.author}   ·   Saved" else message.author,
                    color = colors.primary, style = type.labelLarge)
                message.quote?.let { QuotePreview(it) }
                MessageBody(message.text)
            }
            if (!mine) ReplyButton(message.author, reply)
        }
    }
}

@Composable
private fun ReplyButton(author: String, reply: () -> Unit) {
    IconButton(onClick = reply) {
        Icon(painterResource(R.drawable.reply), contentDescription = "Reply to $author",
            tint = MaterialTheme.colorScheme.onSurfaceVariant)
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
            Text(part.substringAfter('\n').trimEnd(),
                Modifier.background(colors.surfaceVariant, MaterialTheme.shapes.small)
                    .horizontalScroll(rememberScrollState()).padding(gap(3)),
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

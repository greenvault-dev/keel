package dev.keel.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

enum class KeelButtonVariant { Primary, Secondary, Quiet, Danger }

/** A labelled action. The whole shape takes the tap, and the height grows with the label. */
@Composable
fun KeelButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: KeelButtonVariant = KeelButtonVariant.Secondary,
    enabled: Boolean = true,
    busy: Boolean = false,
    fillsWidth: Boolean = true,
) {
    val tokens = keelTokens
    // Each ink and fill is a pair whose contrast the theme checks.
    val ink = when (variant) {
        KeelButtonVariant.Primary -> tokens.colors.accentInk
        KeelButtonVariant.Secondary -> tokens.colors.fg
        KeelButtonVariant.Quiet -> tokens.colors.accent
        KeelButtonVariant.Danger -> tokens.status.danger.fg
    }
    val fill = when (variant) {
        KeelButtonVariant.Primary -> tokens.colors.accentFill
        KeelButtonVariant.Secondary -> tokens.colors.inset
        KeelButtonVariant.Quiet -> Color.Transparent
        KeelButtonVariant.Danger -> tokens.status.danger.soft
    }
    val disabled = if (busy) 1f else .45f
    Button(
        onClick,
        modifier.then(if (fillsWidth) Modifier.fillMaxWidth() else Modifier)
            .heightIn(min = maxOf(tokens.size.controlLg, 48.dp))
            // A transparent label is hidden from TalkBack.
            .semantics { if (busy) contentDescription = label },
        enabled = enabled && !busy,
        shape = RoundedCornerShape(tokens.radius.control),
        colors = ButtonDefaults.buttonColors(
            containerColor = fill, contentColor = ink,
            disabledContainerColor = fill.copy(alpha = fill.alpha * disabled), disabledContentColor = ink.copy(alpha = disabled),
        ),
        contentPadding = PaddingValues(horizontal = tokens.gap(4), vertical = tokens.gap(2)),
    ) {
        // The label stays in place while busy, so the button keeps its size and its name.
        Box(contentAlignment = Alignment.Center) {
            Text(label, Modifier.alpha(if (busy) 0f else 1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium)
            if (busy) CircularProgressIndicator(Modifier.size(tokens.gap(5)), color = ink, strokeWidth = 2.dp)
        }
    }
}

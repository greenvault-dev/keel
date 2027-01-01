package dev.keel.ui

import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/** The Material dialog before an action that is hard to undo. It always offers the cancel button. Both buttons call [onDismiss]. */
@Composable
fun KeelConfirm(
    title: String,
    message: String,
    confirm: String,
    cancel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    destructive: Boolean = true,
) {
    val tokens = keelTokens
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            val color = if (destructive) tokens.status.danger.fg else tokens.colors.accent
            TextButton({ onDismiss(); onConfirm() }, colors = ButtonDefaults.textButtonColors(contentColor = color)) { Text(confirm) }
        },
        dismissButton = { TextButton(onDismiss) { Text(cancel) } },
        title = { Text(title) },
        text = { Text(message, Modifier.verticalScroll(rememberScrollState())) },
    )
}

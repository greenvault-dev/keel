package example.passage

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import java.text.NumberFormat
import kotlinx.coroutines.launch

@Composable
fun Conversation(
    chat: Passage, dark: Boolean, changeTheme: () -> Unit,
    reduced: Boolean, changeMotion: () -> Unit
) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val trigger = remember { FocusRequester() }
    val editor = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var reviewing by rememberSaveable { mutableStateOf(false) }
    val atEnd by remember { derivedStateOf { !list.canScrollBackward } }
    val fixture = chat.fixture
    val colors = MaterialTheme.colorScheme

    Column(Modifier.fillMaxSize().background(colors.background).safeDrawingPadding().imePadding()) {
        Header(chat, dark, changeTheme, reduced, changeMotion) {
            val follow = atEnd
            chat.stream()
            if (follow) list.requestScrollToItem(0)
        }

        Surface(
            onClick = { focus.clearFocus(); reviewing = true },
            modifier = Modifier.fillMaxWidth().padding(horizontal = gap(4), vertical = gap(1)).focusRequester(trigger),
            color = colors.primaryContainer, contentColor = colors.onPrimaryContainer,
            shape = MaterialTheme.shapes.small
        ) {
            Row(Modifier.padding(horizontal = gap(4)).heightIn(min = gap(12)), verticalAlignment = Alignment.CenterVertically) {
                Text(chat.decision?.outcome ?: fixture.approvalTitle, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                Text(if (chat.decision == null) "Review" else "View", style = MaterialTheme.typography.labelLarge)
                Canvas(Modifier.padding(start = gap(2)).size(gap(3))) {
                    val stroke = size.width / 6
                    drawLine(colors.primary, Offset(size.width / 3, 0f), Offset(size.width * .83f, center.y), stroke, StrokeCap.Round)
                    drawLine(colors.primary, Offset(size.width / 3, size.height), Offset(size.width * .83f, center.y), stroke, StrokeCap.Round)
                }
            }
        }

        Box(Modifier.weight(1f)) {
            LazyColumn(
                state = list, reverseLayout = true, modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(vertical = gap(3)),
                verticalArrangement = Arrangement.spacedBy(gap(3), Alignment.Bottom)
            ) {
                items(chat.count, key = chat::id) { index ->
                    val id = chat.id(index)
                    MessageRow(chat.message(id), chat.saved.containsKey(id), fixture, toggle = { chat.toggle(id) }) {
                        chat.replyTo = id
                        editor.requestFocus()
                        keyboard?.show()
                    }
                }
                item(key = "older") {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        TextButton(onClick = chat::older) { Text(fixture.older.label) }
                    }
                }
            }
            if (!atEnd) {
                FilledTonalButton(
                    onClick = { scope.launch { list.scrollToItem(0) } },
                    modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = gap(2)),
                    colors = ButtonDefaults.filledTonalButtonColors(containerColor = colors.inverseSurface, contentColor = colors.inverseOnSurface)
                ) { Text("↓  Latest") }
            }
            chat.notice?.let {
                Surface(
                    modifier = Modifier.align(Alignment.TopCenter).padding(gap(2))
                        .semantics { liveRegion = LiveRegionMode.Polite },
                    color = colors.inverseSurface, contentColor = colors.inverseOnSurface,
                    shape = MaterialTheme.shapes.large
                ) { Text(it, Modifier.padding(horizontal = gap(4), vertical = gap(2)), style = MaterialTheme.typography.labelLarge) }
            }
        }
        Composer(fixture.send.label, editor, chat.quote, cancel = { chat.replyTo = null }) {
            chat.send(it)
            list.requestScrollToItem(0)
        }
    }

    if (reviewing) {
        ReviewSheet(chat) {
            reviewing = false
            trigger.requestFocus()
        }
    }
}

@Composable
private fun Header(
    chat: Passage, dark: Boolean, changeTheme: () -> Unit,
    reduced: Boolean, changeMotion: () -> Unit, stream: () -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Row(Modifier.fillMaxWidth().padding(start = gap(4), end = gap(1), top = gap(2), bottom = gap(2)),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.sail), contentDescription = null, modifier = Modifier.size(gap(8)), tint = colors.primary)
        Column(Modifier.padding(start = gap(3)).weight(1f)) {
            Text(chat.fixture.title, Modifier.semantics { heading() }, color = colors.onBackground, style = type.titleLarge)
            Text("${NumberFormat.getIntegerInstance().format(chat.count)} messages", color = colors.onSurfaceVariant, style = type.bodySmall)
        }
        TextButton(onClick = stream, enabled = !chat.streaming) {
            Text(if (chat.streaming) "Replying…" else chat.fixture.stream.label)
        }
        Box {
            IconButton(onClick = { menu = true }) {
                Canvas(Modifier.size(gap(6)).semantics { contentDescription = "Conversation options" }) {
                    for (i in 1..3) drawCircle(colors.onBackground, size.width / 12, Offset(center.x, size.height * i / 4))
                }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text(chat.fixture.older.label) }, onClick = { chat.older(); menu = false })
                DropdownMenuItem(text = { Text(if (dark) "Light theme" else "Dark theme") }, onClick = { changeTheme(); menu = false })
                DropdownMenuItem(text = { Text(if (reduced) "Use system motion" else "Reduce motion") }, onClick = { changeMotion(); menu = false })
                HorizontalDivider()
                Text("Swipe right to reply, left to save.\nHold a message for both actions.",
                    Modifier.padding(gap(4)), color = colors.onSurfaceVariant, style = type.bodySmall)
            }
        }
    }
}

@Composable
private fun Composer(label: String, editor: FocusRequester, quote: Quote?, cancel: () -> Unit, onSend: (String) -> Unit) {
    var draft by rememberSaveable { mutableStateOf("") }
    val submit = {
        if (draft.isNotBlank()) {
            onSend(draft)
            draft = ""
        }
    }
    val colors = MaterialTheme.colorScheme
    HorizontalDivider()
    if (quote != null) {
        Row(Modifier.fillMaxWidth().background(colors.surface).padding(start = gap(4), end = gap(2), top = gap(2)),
            verticalAlignment = Alignment.CenterVertically) {
            QuotePreview(quote, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite })
            TextButton(onClick = cancel) { Text("Cancel reply") }
        }
    }
    Row(Modifier.fillMaxWidth().background(colors.surface).padding(horizontal = gap(4), vertical = gap(2)),
        horizontalArrangement = Arrangement.spacedBy(gap(2)), verticalAlignment = Alignment.CenterVertically) {
        TextField(
            value = draft, onValueChange = { draft = it },
            modifier = Modifier.weight(1f).focusRequester(editor).onPreviewKeyEvent {
                if (it.key == Key.Enter && !it.isShiftPressed) {
                    if (it.type == KeyEventType.KeyDown && it.nativeKeyEvent.repeatCount == 0) submit()
                    true
                } else false
            },
            placeholder = { Text("Message the crew") },
            maxLines = 4, shape = MaterialTheme.shapes.large,
            colors = TextFieldDefaults.colors(
                focusedContainerColor = colors.surfaceVariant, unfocusedContainerColor = colors.surfaceVariant,
                focusedIndicatorColor = colors.primary, unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent
            ),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { submit() })
        )
        FilledIconButton(onClick = submit, enabled = draft.isNotBlank(), modifier = Modifier.size(gap(12))) {
            val ink = LocalContentColor.current
            Canvas(Modifier.size(gap(6)).semantics { contentDescription = label }) {
                val stroke = size.width / 10
                val top = Offset(center.x, size.height * .13f)
                drawLine(ink, top, Offset(center.x, size.height * .87f), stroke, StrokeCap.Round)
                drawLine(ink, top, Offset(size.width * .18f, size.height * .45f), stroke, StrokeCap.Round)
                drawLine(ink, top, Offset(size.width * .82f, size.height * .45f), stroke, StrokeCap.Round)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReviewSheet(chat: Passage, close: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val fixture = chat.fixture
    val type = MaterialTheme.typography
    val hide = { scope.launch { sheet.hide(); if (!sheet.isVisible) close() } }
    ModalBottomSheet(onDismissRequest = close, sheetState = sheet, containerColor = MaterialTheme.colorScheme.surface) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = gap(6)),
            verticalArrangement = Arrangement.spacedBy(gap(3))) {
            Text(fixture.approvalTitle, style = type.titleLarge, modifier = Modifier.semantics { heading() })
            Text(fixture.approvalDetail, style = type.bodyLarge)
            val decision = chat.decision
            if (decision == null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap(3))) {
                    for (action in listOf(fixture.decline, fixture.approve)) {
                        val choose = { chat.decide(action) }
                        if (action == fixture.approve) {
                            Button(choose, Modifier.weight(1f)) { Text(action.label) }
                        } else {
                            OutlinedButton(choose, Modifier.weight(1f)) { Text(action.label) }
                        }
                    }
                }
            } else {
                Text(decision.outcome, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    style = type.titleMedium, color = MaterialTheme.colorScheme.primary)
            }
            TextButton(onClick = { hide() }, modifier = Modifier.align(Alignment.End)) {
                Text(if (decision == null) "Cancel" else "Done")
            }
            Spacer(Modifier.height(gap(2)))
        }
    }
}
